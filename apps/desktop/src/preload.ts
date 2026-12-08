/**
 * preload.ts — Runs in the sobelpdf desktop window before the page (sandboxed,
 * context-isolated). Tells the reader it is the desktop app; nothing else from
 * Node or Electron is exposed to the page.
 */
import { contextBridge } from 'electron';

contextBridge.exposeInMainWorld('sobelDesktop', { platform: process.platform });
