/**
 * sync/authNative.ts — Google sign-in for the shells that aren't a plain web
 * page. Each returns the same CloudAuth as sync/authWeb.ts:
 *
 *  - Android app: Google Play services' AuthorizationClient in MainActivity
 *    (Google blocks its sign-in page inside WebViews). The bridge call
 *    `SobelNative.authorize(id, interactive)` answers via window.__sobelAuth.
 *  - Desktop app: the Electron main process does the installed-app flow in the
 *    system browser and keeps the refresh token in the OS keychain
 *    (apps/desktop/src/auth.ts, exposed as window.sobelDesktop.auth).
 *  - Chrome extension: chrome.identity.launchWebAuthFlow with the web OAuth
 *    client and a token response (redirect https://<extension-id>.chromiumapp.org/,
 *    registered on that client). Renewal is silent (prompt=none) while the
 *    browser stays signed in to Google; otherwise sync asks to sign in again.
 *
 * Who is signed in (name, email) comes from Google's userinfo endpoint and is
 * kept in localStorage; access tokens are cached per tab in sessionStorage.
 */

import type { CloudAccount, CloudAuth } from '../platform';
import { GOOGLE_WEB_CLIENT_ID, SCOPES } from './config';

const ACCOUNT = 'sobelpdf.auth.account';
const TOKEN = 'sobelpdf.auth.token';

function read<T>(store: Storage, key: string): T | null {
  try {
    return JSON.parse(store.getItem(key) || 'null') as T | null;
  } catch {
    return null;
  }
}
function cacheToken(token: string, seconds: number): string {
  try {
    sessionStorage.setItem(TOKEN, JSON.stringify({ token, exp: Date.now() + (seconds - 120) * 1000 }));
  } catch {
    /* storage blocked: fine, the token is still returned */
  }
  return token;
}
function cachedToken(): string | null {
  const t = read<{ token: string; exp: number }>(sessionStorage, TOKEN);
  return t && t.exp > Date.now() ? t.token : null;
}
function forget(): void {
  sessionStorage.removeItem(TOKEN);
  localStorage.removeItem(ACCOUNT);
}

async function fetchAccount(token: string): Promise<CloudAccount | null> {
  const r = await fetch('https://openidconnect.googleapis.com/v1/userinfo', { headers: { Authorization: `Bearer ${token}` } });
  if (!r.ok) return null;
  const u = await r.json();
  const acc: CloudAccount = { email: u.email ?? '', name: u.name ?? u.email ?? '' };
  localStorage.setItem(ACCOUNT, JSON.stringify(acc));
  return acc;
}

/** Revoke a token at Google (fire and forget; the response isn't readable cross-origin). */
function revoke(token: string): Promise<void> {
  return fetch('https://oauth2.googleapis.com/revoke', {
    method: 'POST',
    mode: 'no-cors',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: `token=${encodeURIComponent(token)}`,
  }).then(() => undefined, () => undefined);
}

const signInError = (err: string | null) =>
  new Error(err === 'cancelled' ? 'Sign-in was cancelled' : `Google sign-in failed${err ? `: ${err}` : ''}`);

// ---- Android -----------------------------------------------------------------------

interface AndroidAuthBridge {
  authorize(id: string, interactive: boolean): void;
}

export function androidAuth(bridge: AndroidAuthBridge): CloudAuth {
  const waiting = new Map<string, (r: { token: string | null; err: string | null }) => void>();
  (window as unknown as { __sobelAuth: unknown }).__sobelAuth = (id: string, token: string | null, err: string | null) => {
    waiting.get(id)?.({ token, err });
    waiting.delete(id);
  };
  const ask = (interactive: boolean) =>
    new Promise<{ token: string | null; err: string | null }>((res) => {
      const id = Math.random().toString(36).slice(2);
      waiting.set(id, res);
      bridge.authorize(id, interactive);
    });
  // Play services doesn't report the expiry; its tokens last an hour.
  const LIFETIME = 3300;

  return {
    async signIn() {
      const r = await ask(true);
      if (!r.token) throw signInError(r.err);
      await fetchAccount(cacheToken(r.token, LIFETIME));
    },
    async signOut() {
      const t = cachedToken();
      forget();
      if (t) await revoke(t);
    },
    async account() {
      return read<CloudAccount>(localStorage, ACCOUNT);
    },
    async token(force = false) {
      if (!localStorage.getItem(ACCOUNT)) return null;
      if (!force) {
        const c = cachedToken();
        if (c) return c;
      }
      const r = await ask(false);
      if (r.token) return cacheToken(r.token, LIFETIME);
      if (r.err === 'needs_consent') {
        forget();
        return null;
      }
      throw new Error(r.err || 'Google sign-in failed');
    },
  };
}

// ---- Desktop (Electron) ----------------------------------------------------------------

interface DesktopAuthBridge {
  configured: boolean;
  signIn(): Promise<void>;
  token(force?: boolean): Promise<string | null>;
  signedIn(): Promise<boolean>;
  signOut(): Promise<void>;
}

export function desktopAuth(bridge: DesktopAuthBridge): CloudAuth {
  return {
    async signIn() {
      try {
        await bridge.signIn();
      } catch (e) {
        // Electron wraps errors from the main process: "Error invoking remote method …: Error: <msg>".
        throw new Error(String((e as Error)?.message ?? e).replace(/^.*?Error: /, ''));
      }
      const t = await bridge.token();
      if (t) await fetchAccount(t);
    },
    async signOut() {
      forget();
      await bridge.signOut();
    },
    async account() {
      if (!(await bridge.signedIn())) {
        localStorage.removeItem(ACCOUNT);
        return null;
      }
      const acc = read<CloudAccount>(localStorage, ACCOUNT);
      if (acc) return acc;
      const t = await bridge.token().catch(() => null);
      return t ? fetchAccount(t) : null;
    },
    async token(force = false) {
      const t = await bridge.token(force);
      if (!t) localStorage.removeItem(ACCOUNT);
      return t;
    },
  };
}

// ---- Chrome extension ------------------------------------------------------------------

export function extensionAuth(): CloudAuth | null {
  if (!GOOGLE_WEB_CLIENT_ID || typeof chrome === 'undefined' || !chrome.identity?.launchWebAuthFlow) return null;
  let pending: Promise<string | null> | null = null;

  const flow = async (interactive: boolean): Promise<string | null> => {
    const state = Math.random().toString(36).slice(2);
    const acc = read<CloudAccount>(localStorage, ACCOUNT);
    const q = new URLSearchParams({
      client_id: GOOGLE_WEB_CLIENT_ID,
      redirect_uri: chrome.identity.getRedirectURL(),
      response_type: 'token',
      scope: SCOPES.join(' '),
      state,
      include_granted_scopes: 'true',
      prompt: interactive ? 'consent select_account' : 'none',
    });
    if (!interactive && acc?.email) q.set('login_hint', acc.email);
    let back: string | undefined;
    try {
      back = await chrome.identity.launchWebAuthFlow({ url: `https://accounts.google.com/o/oauth2/v2/auth?${q}`, interactive });
    } catch (e) {
      if (interactive) throw signInError(/did not approve|cancel|closed/i.test(String(e)) ? 'cancelled' : String((e as Error)?.message ?? e));
      return null; // silent renewal needs the user: signed out
    }
    const p = new URLSearchParams(new URL(back ?? '').hash.slice(1));
    if (p.get('state') !== state || !p.get('access_token')) {
      if (interactive) throw signInError(p.get('error'));
      return null;
    }
    const scope = p.get('scope') ?? '';
    if (!scope.includes('drive.appdata') || !scope.includes('drive.file')) {
      throw new Error('Google Drive access was not allowed, so sync can’t work. Sign in again and keep both boxes ticked.');
    }
    return cacheToken(p.get('access_token')!, Number(p.get('expires_in')) || 3600);
  };

  return {
    async signIn() {
      const t = await flow(true);
      if (t) await fetchAccount(t);
    },
    async signOut() {
      const t = cachedToken();
      forget();
      if (t) await revoke(t);
    },
    async account() {
      return read<CloudAccount>(localStorage, ACCOUNT);
    },
    async token(force = false) {
      if (!localStorage.getItem(ACCOUNT)) return null;
      if (!force) {
        const c = cachedToken();
        if (c) return c;
      }
      return (pending ??= flow(false)
        .then((t) => {
          if (!t) forget();
          return t;
        })
        .finally(() => (pending = null)));
    },
  };
}
