/**
 * auth.ts — Google sign-in for the desktop app's Drive sync (main process).
 *
 * The installed-app flow Google recommends for desktop programs: PKCE + a
 * loopback redirect. sign-in opens Google in the system browser (never inside
 * the app window), a one-shot HTTP server on 127.0.0.1:<random port> receives
 * the code, and the main process exchanges it for tokens.
 *
 * Uses a "Desktop app" OAuth client. Google treats its secret as not
 * confidential (it ships inside every copy), but it is still injected at build
 * time (GOOGLE_DESKTOP_CLIENT_ID / GOOGLE_DESKTOP_CLIENT_SECRET, see
 * vite.config.ts) rather than committed, so code scanners don't flag the repo.
 *
 * The refresh token is encrypted with the OS keychain (safeStorage) in
 * userData/google-auth.bin. The page (preload.ts → sobelDesktop.auth) only
 * ever sees short-lived access tokens.
 */
import { app, safeStorage, shell } from 'electron';
import { createServer } from 'node:http';
import { randomBytes, createHash } from 'node:crypto';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

declare const __GOOGLE_DESKTOP_CLIENT_ID__: string;
declare const __GOOGLE_DESKTOP_CLIENT_SECRET__: string;
const CLIENT_ID = __GOOGLE_DESKTOP_CLIENT_ID__;
const CLIENT_SECRET = __GOOGLE_DESKTOP_CLIENT_SECRET__;

const SCOPES = 'openid email profile https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/drive.appdata';
const store = () => join(app.getPath('userData'), 'google-auth.bin');

let access: { token: string; exp: number } | null = null;
let refreshing: Promise<string | null> | null = null;

export const authConfigured = () => !!CLIENT_ID && !!CLIENT_SECRET;

const b64url = (b: Buffer) => b.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

function readRefresh(): string | null {
  try {
    if (!existsSync(store())) return null;
    const raw = readFileSync(store());
    return safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(raw) : raw.toString('utf8');
  } catch {
    return null;
  }
}

function writeRefresh(token: string | null): void {
  if (!token) return void rmSync(store(), { force: true });
  const data = safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(token) : Buffer.from(token, 'utf8');
  writeFileSync(store(), data, { mode: 0o600 });
}

async function tokenRequest(params: Record<string, string>): Promise<any> {
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: CLIENT_ID, client_secret: CLIENT_SECRET, ...params }).toString(),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(data.error_description || data.error || `HTTP ${r.status}`), { code: data.error });
  return data;
}

const PAGE = (msg: string) =>
  `<!doctype html><meta charset="utf-8"><title>sobelpdf</title><body style="font:16px system-ui;display:grid;place-items:center;height:90vh;margin:0;background:#1a1c22;color:#eee"><p>${msg}</p></body>`;

/** Sign in through the system browser; resolves once Google sends the code back. */
export async function signIn(): Promise<void> {
  if (!authConfigured()) throw new Error('Google sign-in is not set up in this build');
  const verifier = b64url(randomBytes(48));
  const challenge = b64url(createHash('sha256').update(verifier).digest());
  const state = b64url(randomBytes(16));

  const { code, redirectUri } = await new Promise<{ code: string; redirectUri: string }>((resolve, reject) => {
    const server = createServer((req, res) => {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      if (url.pathname !== '/') return void res.writeHead(404).end();
      const ok = url.searchParams.get('state') === state && url.searchParams.get('code');
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(PAGE(ok ? 'Signed in. You can close this tab and go back to sobelpdf.' : 'Sign-in was cancelled. You can close this tab.'));
      clearTimeout(timer);
      server.close();
      if (ok) resolve({ code: url.searchParams.get('code')!, redirectUri });
      else reject(new Error(url.searchParams.get('error') === 'access_denied' ? 'cancelled' : 'Sign-in failed'));
    });
    let redirectUri = '';
    const timer = setTimeout(() => {
      server.close();
      reject(new Error('Sign-in timed out'));
    }, 5 * 60_000);
    server.listen(0, '127.0.0.1', () => {
      const port = (server.address() as { port: number }).port;
      redirectUri = `http://127.0.0.1:${port}`;
      const q = new URLSearchParams({
        client_id: CLIENT_ID, redirect_uri: redirectUri, response_type: 'code', scope: SCOPES,
        code_challenge: challenge, code_challenge_method: 'S256', state,
        access_type: 'offline', prompt: 'consent select_account', include_granted_scopes: 'true',
      });
      void shell.openExternal(`https://accounts.google.com/o/oauth2/v2/auth?${q}`);
    });
  });

  const t = await tokenRequest({ code, code_verifier: verifier, redirect_uri: redirectUri, grant_type: 'authorization_code' });
  const scope = String(t.scope ?? '');
  if (!scope.includes('drive.appdata') || !scope.includes('drive.file')) {
    throw new Error('Google Drive access was not allowed, so sync can’t work. Sign in again and keep both boxes ticked.');
  }
  if (t.refresh_token) writeRefresh(t.refresh_token);
  access = { token: t.access_token, exp: Date.now() + (t.expires_in - 120) * 1000 };
}

/** A valid access token, refreshed when needed; null when signed out. */
export async function getToken(force = false): Promise<string | null> {
  if (!force && access && access.exp > Date.now()) return access.token;
  const rt = readRefresh();
  if (!rt) return null;
  return (refreshing ??= (async () => {
    try {
      const t = await tokenRequest({ refresh_token: rt, grant_type: 'refresh_token' });
      access = { token: t.access_token, exp: Date.now() + (t.expires_in - 120) * 1000 };
      return access.token;
    } catch (e) {
      if ((e as { code?: string }).code === 'invalid_grant') {
        writeRefresh(null);
        access = null;
        return null;
      }
      throw e;
    } finally {
      refreshing = null;
    }
  })());
}

export async function signOut(): Promise<void> {
  const rt = readRefresh();
  writeRefresh(null);
  access = null;
  if (rt) {
    await fetch('https://oauth2.googleapis.com/revoke', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token: rt }).toString(),
    }).catch(() => {});
  }
}

export const signedIn = () => !!readRefresh();
