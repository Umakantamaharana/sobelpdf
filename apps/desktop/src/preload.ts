/**
 * preload.ts — Runs in the sobelpdf desktop window before the page (sandboxed,
 * context-isolated). Tells the reader it is the desktop app, and exposes
 * Google sign-in for Drive sync (main process, auth.ts) as `sobelDesktop.auth`.
 * Nothing else from Node or Electron reaches the page.
 */
import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('sobelDesktop', {
  platform: process.platform,
  auth: {
    /** Whether this build has a Google client (answered once, synchronously). */
    configured: ipcRenderer.sendSync('auth:configured') as boolean,
    signIn: (): Promise<void> => ipcRenderer.invoke('auth:signIn'),
    token: (force = false): Promise<string | null> => ipcRenderer.invoke('auth:token', force),
    signedIn: (): Promise<boolean> => ipcRenderer.invoke('auth:signedIn'),
    signOut: (): Promise<void> => ipcRenderer.invoke('auth:signOut'),
  },
});
