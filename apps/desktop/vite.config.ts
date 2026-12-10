/**
 * Desktop app build: bundles the Electron main process and preload script into
 * dist-electron/ (CommonJS, Node target). The window content is the web app
 * build (apps/web/dist), which electron-builder packs as web/ (see
 * electron-builder.yml); build it first with `npm run build:web`.
 * Google sign-in client values are compiled in from the environment (below).
 */
import { defineConfig } from 'vite';
import { builtinModules } from 'node:module';
import { resolve, join } from 'node:path';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';

const root = import.meta.dirname;

// Google "Desktop app" OAuth client for Drive sign-in (src/auth.ts). From the
// environment (CI secrets), else from ~/.config/sobelpdf/google-oauth.env on the
// developer's machine. Without them the build works and simply hides sync.
const localEnv: Record<string, string> = {};
const envFile = join(homedir(), '.config/sobelpdf/google-oauth.env');
if (existsSync(envFile)) {
  for (const line of readFileSync(envFile, 'utf8').split('\n')) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (m) localEnv[m[1]] = m[2];
  }
}
const env = (k: string) => process.env[k] ?? localEnv[k] ?? '';

export default defineConfig({
  root,
  define: {
    __GOOGLE_DESKTOP_CLIENT_ID__: JSON.stringify(env('GOOGLE_DESKTOP_CLIENT_ID')),
    __GOOGLE_DESKTOP_CLIENT_SECRET__: JSON.stringify(env('GOOGLE_DESKTOP_CLIENT_SECRET')),
  },
  build: {
    outDir: 'dist-electron',
    emptyOutDir: true,
    ssr: true,
    target: 'node22',
    minify: false,
    rolldownOptions: {
      input: { main: resolve(root, 'src/main.ts'), preload: resolve(root, 'src/preload.ts') },
      external: ['electron', ...builtinModules, ...builtinModules.map((m) => `node:${m}`)],
      output: { format: 'cjs', entryFileNames: '[name].cjs' },
    },
  },
});
