/**
 * sync/authWeb.ts — "Sign in with Google" for the web app (browser / PWA).
 *
 * Authorization-code flow with PKCE, as a full-page redirect: the app runs
 * with `Cross-Origin-Opener-Policy: same-origin` (needed for the AI voice's
 * threads), which cuts a popup off from its opener, so popups can't hand the
 * result back. The page goes to Google, Google sends it back to the app's own
 * URL with `?code=…&state=…`, and `completeSignIn()` (called by viewer.ts on
 * startup) finishes the job.
 *
 * Google only hands out refresh tokens to clients that present the client
 * secret, so the code is exchanged by the website's small serverless function
 * (`/api/auth/token`). It keeps the refresh token in an HttpOnly cookie that
 * page scripts can't read, and `/api/auth/refresh` turns it into short-lived
 * access tokens. Nothing is stored server-side.
 *
 * The access token (about an hour) is cached in sessionStorage so the page
 * loads that open each document don't each go back to the server.
 */

import type { CloudAccount, CloudAuth } from '../platform';
import { AUTH_API, GOOGLE_WEB_CLIENT_ID, SCOPES, SYNC_PUBLIC } from './config';

const PENDING = 'sobelpdf.auth.pending';
const TOKEN = 'sobelpdf.auth.token';
const ACCOUNT = 'sobelpdf.auth.account';

function b64url(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function randomString(n = 48): string {
  return b64url(crypto.getRandomValues(new Uint8Array(n)));
}

async function challengeFor(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return b64url(new Uint8Array(digest));
}

/** The app's own folder URL, registered in Google Cloud as the redirect URI. */
function redirectUri(): string {
  return new URL('./', location.href).href.split('?')[0];
}

function readJson<T>(store: Storage, key: string): T | null {
  try {
    return JSON.parse(store.getItem(key) || 'null') as T | null;
  } catch {
    return null;
  }
}

async function api(path: string, body?: unknown): Promise<Response> {
  return fetch(`${AUTH_API}/${path}`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'sobelpdf' },
    body: JSON.stringify(body ?? {}),
  });
}

const PREVIEW = 'sobelpdf.sync.preview';

/** Before Google verifies the app, only browsers opted in with ?sync-preview=1 see sync. */
function syncAllowed(): boolean {
  if (SYNC_PUBLIC) return true;
  try {
    const flag = new URLSearchParams(location.search).get('sync-preview');
    if (flag === '1') localStorage.setItem(PREVIEW, '1');
    if (flag === '0') localStorage.removeItem(PREVIEW);
    return localStorage.getItem(PREVIEW) === '1';
  } catch {
    return false;
  }
}

export function webAuth(): CloudAuth | null {
  if (!GOOGLE_WEB_CLIENT_ID || !/^https?:$/.test(location.protocol) || !syncAllowed()) return null;
  let refreshing: Promise<string | null> | null = null;

  const saveToken = (t: { access_token: string; expires_in: number }) => {
    const rec = { token: t.access_token, exp: Date.now() + (t.expires_in - 120) * 1000 };
    try {
      sessionStorage.setItem(TOKEN, JSON.stringify(rec));
    } catch {
      /* private mode: the token still lives for this call */
    }
    return rec.token;
  };

  const fetchAccount = async (token: string): Promise<CloudAccount | null> => {
    const r = await fetch('https://openidconnect.googleapis.com/v1/userinfo', { headers: { Authorization: `Bearer ${token}` } });
    if (!r.ok) return null;
    const u = await r.json();
    const acc: CloudAccount = { email: u.email ?? '', name: u.name ?? u.email ?? '' };
    localStorage.setItem(ACCOUNT, JSON.stringify(acc));
    return acc;
  };

  const auth: CloudAuth = {
    async signIn() {
      const verifier = randomString();
      const state = randomString(16);
      sessionStorage.setItem(PENDING, JSON.stringify({ verifier, state, back: location.href }));
      const q = new URLSearchParams({
        client_id: GOOGLE_WEB_CLIENT_ID,
        redirect_uri: redirectUri(),
        response_type: 'code',
        scope: SCOPES.join(' '),
        code_challenge: await challengeFor(verifier),
        code_challenge_method: 'S256',
        state,
        access_type: 'offline',
        include_granted_scopes: 'true',
        // Ask again so Google returns a refresh token even on a repeat sign-in.
        prompt: 'consent select_account',
      });
      location.assign(`https://accounts.google.com/o/oauth2/v2/auth?${q}`);
    },

    async completeSignIn() {
      const params = new URLSearchParams(location.search);
      const pending = readJson<{ verifier: string; state: string; back: string }>(sessionStorage, PENDING);
      if (!pending || !params.get('state')) return false;
      if (params.get('state') !== pending.state) return false;
      sessionStorage.removeItem(PENDING);
      const back = pending.back || redirectUri();
      const code = params.get('code');
      if (!code) {
        // Cancelled on Google's page (error=access_denied): back to where we were.
        location.replace(back);
        return true;
      }
      const r = await api('token', { code, verifier: pending.verifier, redirect_uri: redirectUri() });
      if (!r.ok) throw new Error(`Sign-in failed (${r.status})`);
      const t = await r.json();
      const granted = String(t.scope ?? '');
      if (!granted.includes('drive.appdata') || !granted.includes('drive.file')) {
        await api('logout');
        throw new Error('Google Drive access was not allowed, so sync can’t work. Sign in again and keep both boxes ticked.');
      }
      await fetchAccount(saveToken(t));
      location.replace(back);
      return true;
    },

    async signOut() {
      sessionStorage.removeItem(TOKEN);
      localStorage.removeItem(ACCOUNT);
      await api('logout').catch(() => {});
    },

    async account() {
      return readJson<CloudAccount>(localStorage, ACCOUNT);
    },

    async token(force = false) {
      if (!localStorage.getItem(ACCOUNT)) return null;
      const cached = readJson<{ token: string; exp: number }>(sessionStorage, TOKEN);
      if (!force && cached && cached.exp > Date.now()) return cached.token;
      return (refreshing ??= (async () => {
        try {
          const r = await api('refresh');
          if (r.status === 401) {
            // The cookie is gone or Google revoked access: signed out.
            sessionStorage.removeItem(TOKEN);
            localStorage.removeItem(ACCOUNT);
            return null;
          }
          if (!r.ok) throw new Error(`Couldn't reach the sign-in server (${r.status})`);
          return saveToken(await r.json());
        } finally {
          refreshing = null;
        }
      })());
    },
  };
  return auth;
}
