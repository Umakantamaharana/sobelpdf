/**
 * sync/config.ts — Google sign-in and Drive settings shared by every shell.
 *
 * The OAuth client ID is public (it appears in the sign-in URL); the client
 * secret is not, and lives only in the website's server environment
 * (Vercel → GOOGLE_CLIENT_SECRET, used by sobelpdf-chrome-extension/api/auth).
 * VITE_GOOGLE_WEB_CLIENT_ID overrides the client ID at build time (tests use a
 * fake one); an empty value hides sync.
 */

export const GOOGLE_WEB_CLIENT_ID: string =
  (import.meta.env?.VITE_GOOGLE_WEB_CLIENT_ID as string | undefined) ??
  '61270789887-jjl650pah36din5merlrue9nnk87b1ra.apps.googleusercontent.com';

/**
 * While the Google project is in "Testing" (only listed test users can sign
 * in), sync stays hidden unless this browser opted in by opening the app once
 * with `?sync-preview=1` (`?sync-preview=0` opts out). Set to true once Google
 * has verified the app. (Public since 10 December 2026.)
 */
export const SYNC_PUBLIC = true;

/**
 * openid/email/profile: show who is signed in.
 * drive.file: only the PDFs this app uploads (a visible "sobelpdf" folder).
 * drive.appdata: a hidden per-app folder for annotations and settings.
 * Both Drive scopes are Google's recommended, non-sensitive ones.
 */
export const SCOPES = [
  'openid',
  'email',
  'profile',
  'https://www.googleapis.com/auth/drive.file',
  'https://www.googleapis.com/auth/drive.appdata',
];

/** The website's token-exchange functions (same origin as the web app). */
export const AUTH_API = '/api/auth';

/** Biggest PDF uploaded to Drive. */
export const MAX_PDF_UPLOAD = 200 * 1024 * 1024;

/** Name of the visible Drive folder that holds uploaded PDFs. */
export const PDF_FOLDER = 'sobelpdf';
