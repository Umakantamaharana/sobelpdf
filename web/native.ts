/**
 * native.ts — Glue for the Android app (Capacitor shell around this web build).
 * Does nothing in a browser. When the OS hands us a PDF ("Open with", "Share",
 * or default app), open it in the reader through Capacitor's local content
 * route, and make the system Back button walk back through the app's history.
 */
type Cap = { isNativePlatform?: () => boolean; convertFileSrc?: (u: string) => string };
const cap = (window as unknown as { Capacitor?: Cap }).Capacitor;

if (cap?.isNativePlatform?.()) {
  const open = (url: string) => {
    if (!/^(content|file):/i.test(url)) return;
    const src = cap.convertFileSrc ? cap.convertFileSrc(url) : url;
    const next = new URL('./', location.href);
    next.searchParams.set('file', src);
    if (location.href !== next.href) location.href = next.href;
  };
  import('@capacitor/app').then(({ App }) => {
    App.getLaunchUrl().then((r) => r?.url && open(r.url)).catch(() => {});
    App.addListener('appUrlOpen', (e) => open(e.url));
    App.addListener('backButton', ({ canGoBack }) => {
      if (canGoBack) history.back();
      else App.minimizeApp();
    });
  });
}
export {};
