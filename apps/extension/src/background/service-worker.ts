/**
 * service-worker.ts — MV3 background coordinator.
 *
 * Responsibilities (kept light — the worker may be killed after ~30s idle):
 *  - Register dynamic declarativeNetRequest rules that redirect top-level
 *    .pdf navigations and known extensionless PDF URLs (e.g. arXiv) into our
 *    viewer before Chrome starts its built-in viewer.
 *  - Listen to `webRequest.onHeadersReceived` for `Content-Type: application/pdf`
 *    so any extensionless PDF (e.g. OpenReview, server endpoints) and wrapper
 *    iframes (e.g. IEEE Xplore `stamp.jsp`) also open in sobelpdf.
 *  - Honour the popup's on/off switch (`general.enabled`): off removes the
 *    redirects so the browser's own PDF viewer is used, and reader tabs are
 *    moved to it (`switch-to-native`); on moves open .pdf tabs back.
 *  - Provide a context-menu + command to open the current tab's PDF in sobelpdf.
 *  - First install without "Allow access to file URLs" (a store install):
 *    open the reader's home screen, which explains how to turn it on.
 *  - Open URLs in the reader on request from the popup.
 *  - Challenge-gated sites (Cloudflare / bot checks on ResearchGate,
 *    ScienceDirect, …): when the reader can't fetch a PDF it asks to open the
 *    original URL; the tab is then "watched" (a per-tab DNR session ALLOW rule
 *    lets the site's check run natively) and the first real PDF response is
 *    handed back to the reader. Hosts that needed this are remembered for the
 *    browser session so later PDFs there load natively first.
 */

import { settings } from '@sobelpdf/reader/core/settings';

const VIEWER_PATH = 'src/viewer/viewer.html';
const PDF_RULE_ID = 1001;
const EXTENSIONLESS_RULE_IDS = [1002, 1003];
/** Session ALLOW rules: one per watched tab, plus one for learned challenge hosts. */
const WATCH_RULE_BASE_ID = 9000;
const WATCH_RULE_SLOTS = 200;
const HOSTS_RULE_ID = 8999;
const WATCH_TTL_MS = 2 * 60_000;
const STATE_KEY = 'sobelpdf.sw.challenge';

/**
 * A tab that we sent to the original URL so the site's own check (Cloudflare,
 * login, "are you a robot") can run natively. While watched, DNR doesn't
 * redirect the tab, and the first real PDF response in it is sent back to the
 * reader. `redirects` counts those hand-backs: after one, a further failure
 * means the site also blocks the reader's own fetch, so the PDF stays in
 * Chrome's viewer (no loop).
 */
interface Watch { url: string; ruleId: number; redirects: number; expires: number }
interface ChallengeState { watches: Record<string, Watch>; hosts: string[] }

function normalizePdfUrl(url: string): string {
  const trimmed = url.trim();
  const withScheme = /^(?:https?|file|blob|data|chrome-extension):/i.test(trimmed)
    ? trimmed
    : `https://${trimmed}`;
  return withScheme.replace(
    /^(https?:\/\/ieeexplore\.ieee\.org)\/stamp\/stamp\.jsp/i,
    '$1/stampPDF/getPDF.jsp',
  );
}

function viewerUrl(fileUrl: string): string {
  const normalized = normalizePdfUrl(fileUrl);
  const base = chrome.runtime.getURL(VIEWER_PATH);
  if (normalized.startsWith(base)) return normalized;
  return base + '?file=' + encodeURIComponent(normalized);
}

let statePromise: Promise<ChallengeState> | null = null;

function loadState(): Promise<ChallengeState> {
  statePromise ??= chrome.storage.session
    .get(STATE_KEY)
    .then((r) => (r[STATE_KEY] as ChallengeState | undefined) ?? { watches: {}, hosts: [] })
    .catch(() => ({ watches: {}, hosts: [] }));
  return statePromise;
}

async function saveState(st: ChallengeState): Promise<void> {
  await chrome.storage.session.set({ [STATE_KEY]: st }).catch(() => {});
}

/** Drop expired watches and their DNR rules. */
async function pruneWatches(st: ChallengeState): Promise<void> {
  const now = Date.now();
  const dead = Object.entries(st.watches).filter(([, w]) => w.expires < now);
  if (!dead.length) return;
  for (const [tab] of dead) delete st.watches[tab];
  await chrome.declarativeNetRequest
    .updateSessionRules({ removeRuleIds: dead.map(([, w]) => w.ruleId) })
    .catch(() => {});
  await saveState(st);
}

async function updateHostsRule(hosts: string[]): Promise<void> {
  const { MAIN_FRAME } = chrome.declarativeNetRequest.ResourceType;
  const { ALLOW } = chrome.declarativeNetRequest.RuleActionType;
  await chrome.declarativeNetRequest
    .updateSessionRules({
      removeRuleIds: [HOSTS_RULE_ID],
      addRules: hosts.length
        ? [{
            id: HOSTS_RULE_ID,
            priority: 5,
            action: { type: ALLOW },
            // Load .pdf URLs on these hosts natively first; the header listener
            // brings real PDF responses into the reader after any site check.
            condition: { requestDomains: hosts, resourceTypes: [MAIN_FRAME] },
          }]
        : [],
    })
    .catch(() => {});
}

/**
 * Open `url` in the tab without the reader in the way. `auto` (the reader
 * could not fetch it) watches the tab and remembers the host; a manual
 * "Open original URL" keeps the tab in Chrome's own viewer.
 */
async function openOriginal(url: string, tabId: number | undefined, auto: boolean): Promise<void> {
  if (tabId == null) {
    await chrome.tabs.create({ url });
    return;
  }
  const st = await loadState();
  await pruneWatches(st);
  let host = '';
  try {
    host = new URL(url).hostname;
  } catch {
    // not a URL we can learn from
  }
  const knownHost = !!host && st.hosts.includes(host);
  if (auto && host && !knownHost) {
    st.hosts = [...st.hosts, host].slice(-50);
    await updateHostsRule(st.hosts);
  }

  const prev = st.watches[String(tabId)];
  const used = new Set(Object.values(st.watches).map((w) => w.ruleId));
  let ruleId = prev?.ruleId ?? WATCH_RULE_BASE_ID;
  if (!prev) {
    for (let i = 0; i < WATCH_RULE_SLOTS; i++) {
      if (!used.has(WATCH_RULE_BASE_ID + i)) {
        ruleId = WATCH_RULE_BASE_ID + i;
        break;
      }
    }
  }
  // Already handed back once (or a known host whose check passed but the
  // reader is still refused): don't redirect again — stay in Chrome's viewer.
  const redirects = !auto ? 99 : Math.max(prev?.redirects ?? 0, knownHost ? 1 : 0);
  st.watches[String(tabId)] = { url, ruleId, redirects, expires: Date.now() + WATCH_TTL_MS };
  const { MAIN_FRAME } = chrome.declarativeNetRequest.ResourceType;
  const { ALLOW } = chrome.declarativeNetRequest.RuleActionType;
  await chrome.declarativeNetRequest
    .updateSessionRules({
      removeRuleIds: [ruleId],
      addRules: [{
        id: ruleId,
        priority: 10,
        action: { type: ALLOW },
        condition: { tabIds: [tabId], resourceTypes: [MAIN_FRAME] },
      }],
    })
    .catch(() => {});
  await saveState(st);
  await chrome.tabs.update(tabId, { url }).catch(() => {});
}

async function endWatch(tabId: number): Promise<void> {
  const st = await loadState();
  const w = st.watches[String(tabId)];
  if (!w) return;
  delete st.watches[String(tabId)];
  await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [w.ruleId] }).catch(() => {});
  await saveState(st);
}

/** Per-tab session rules that make the reader's own PDF fetch look like the
 *  browser's: ids REFERER_RULE_BASE_ID + slot (one slot per tab). */
const REFERER_RULE_BASE_ID = 9500;
const REFERER_RULE_SLOTS = 400;

function refererRuleId(tabId: number): number {
  return REFERER_RULE_BASE_ID + (tabId % REFERER_RULE_SLOTS);
}

/**
 * Before the reader fetches `url`, send the Referer the site expects (and drop
 * the chrome-extension:// Origin) on the reader tab's requests to that host.
 * Publishers' file servers (e.g. pdf.sciencedirectassets.com) answer an HTML
 * error page instead of the PDF when the Referer is missing; the browser's own
 * navigation sends it, the extension's fetch does not.
 */
async function prepareFetch(url: string, referer: string, tabId: number | undefined): Promise<void> {
  if (tabId == null) return;
  let host: string;
  try {
    host = new URL(url).hostname;
    new URL(referer);
  } catch {
    return;
  }
  const id = refererRuleId(tabId);
  const { XMLHTTPREQUEST, OTHER } = chrome.declarativeNetRequest.ResourceType;
  const { MODIFY_HEADERS } = chrome.declarativeNetRequest.RuleActionType;
  const { SET, REMOVE } = chrome.declarativeNetRequest.HeaderOperation;
  const rule = (headers: chrome.declarativeNetRequest.ModifyHeaderInfo[]): chrome.declarativeNetRequest.Rule => ({
    id,
    priority: 20,
    action: { type: MODIFY_HEADERS, requestHeaders: headers },
    condition: { tabIds: [tabId], requestDomains: [host], resourceTypes: [XMLHTTPREQUEST, OTHER] },
  });
  try {
    await chrome.declarativeNetRequest.updateSessionRules({
      removeRuleIds: [id],
      addRules: [rule([
        { header: 'referer', operation: SET, value: referer },
        { header: 'origin', operation: REMOVE },
      ])],
    });
  } catch {
    // Fall back to the Referer alone if this Chrome refuses to touch Origin.
    await chrome.declarativeNetRequest
      .updateSessionRules({ removeRuleIds: [id], addRules: [rule([{ header: 'referer', operation: SET, value: referer }])] })
      .catch(() => {});
  }
}

chrome.tabs.onRemoved.addListener((tabId) => {
  void endWatch(tabId);
  void chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [refererRuleId(tabId)] }).catch(() => {});
});

/**
 * The popup's on/off switch (`general.enabled`). Off: the redirect rules are
 * removed and PDF responses are left alone, so Chrome's own viewer opens them.
 * Explicit requests (context menu, Alt+Shift+P, popup URL) still use the reader.
 */
const settingsReady = settings.init().catch(() => {});

/** Set when a reader tab reports the switch went off, which can arrive a
 *  moment before this worker's own copy of the settings catches up. */
let switchedOffAt = 0;

async function readerEnabled(): Promise<boolean> {
  await settingsReady;
  if (Date.now() - switchedOffAt < 5000) return false;
  return settings.get<boolean>('general.enabled') !== false;
}

async function applyEnabled(): Promise<void> {
  if (await readerEnabled()) {
    await installPdfRedirectRule();
  } else {
    await chrome.declarativeNetRequest
      .updateDynamicRules({ removeRuleIds: [PDF_RULE_ID, ...EXTENSIONLESS_RULE_IDS] })
      .catch(() => {});
  }
}

void settingsReady.then(() =>
  settings.subscribe('general.enabled', () => {
    if (settings.get<boolean>('general.enabled') !== false) switchedOffAt = 0;
    void applyEnabled().then(async () => {
      if (await readerEnabled()) await reopenNativePdfTabs();
    });
  }),
);

/**
 * Switch turned back on: tabs showing a PDF in the browser's own viewer move
 * to the reader without a reload. Only URLs that clearly name a .pdf are
 * touched (extensionless PDFs can't be told apart from web pages here).
 * Turning it off is handled by each reader tab (`switch-to-native`), since
 * the tab knows its page and whether its file can be reopened at all.
 */
async function reopenNativePdfTabs(): Promise<void> {
  const tabs = await chrome.tabs.query({ url: ['http://*/*', 'https://*/*', 'file:///*'] }).catch(() => []);
  for (const tab of tabs) {
    if (tab.id == null || !tab.url) continue;
    try {
      const u = new URL(tab.url);
      if (!/\.pdf$/i.test(u.pathname)) continue;
    } catch {
      continue;
    }
    void chrome.tabs.update(tab.id, { url: viewerUrl(tab.url) }).catch(() => {});
  }
}

async function installPdfRedirectRule(): Promise<void> {
  const target = chrome.runtime.getURL(VIEWER_PATH);
  const { MAIN_FRAME } = chrome.declarativeNetRequest.ResourceType;
  const { REDIRECT } = chrome.declarativeNetRequest.RuleActionType;
  await chrome.declarativeNetRequest.updateDynamicRules({
    removeRuleIds: [PDF_RULE_ID, ...EXTENSIONLESS_RULE_IDS],
    addRules: [
      {
        id: PDF_RULE_ID,
        priority: 1,
        action: { type: REDIRECT, redirect: { regexSubstitution: `${target}?file=\\0` } },
        condition: {
          // http(s) and file:// PDFs where .pdf is in the path (not inside ?query or #fragment).
          // file:// also needs "Allow access to file URLs" enabled on the extension card.
          regexFilter: '^(https?|file)://[^?#]*\\.pdf([?#].*)?$',
          isUrlFilterCaseSensitive: false,
          resourceTypes: [MAIN_FRAME],
        },
      },
      {
        id: EXTENSIONLESS_RULE_IDS[0],
        priority: 1,
        action: { type: REDIRECT, redirect: { regexSubstitution: `${target}?file=\\0` } },
        condition: {
          regexFilter: '^https?://([a-z0-9-]+\\.)?arxiv\\.org/pdf/[^?#]+([?#].*)?$',
          resourceTypes: [MAIN_FRAME],
        },
      },
      {
        id: EXTENSIONLESS_RULE_IDS[1],
        priority: 1,
        action: { type: REDIRECT, redirect: { regexSubstitution: `${target}?file=\\0` } },
        condition: {
          regexFilter: '^https?://ieeexplore\\.ieee\\.org/stampPDF/getPDF\\.jsp([?#].*)?$',
          resourceTypes: [MAIN_FRAME],
        },
      },
    ],
  });
}

function headerValue(headers: chrome.webRequest.HttpHeader[] | undefined, name: string): string {
  if (!headers) return '';
  const target = name.toLowerCase();
  return headers.find((h) => h.name.toLowerCase() === target)?.value ?? '';
}

function isPdfResponse(details: chrome.webRequest.WebResponseHeadersDetails): boolean {
  if (details.statusCode < 200 || details.statusCode >= 300) return false;
  if (details.tabId < 0 || details.url.startsWith('chrome-extension://')) return false;
  const ct = headerValue(details.responseHeaders, 'content-type').split(';')[0].trim().toLowerCase();
  if (ct !== 'application/pdf') return false;
  const cd = headerValue(details.responseHeaders, 'content-disposition').trim().toLowerCase();
  if (cd.startsWith('attachment')) return false;
  return true;
}

function isPdfWrapperTab(tabUrl: string | undefined, frameUrl: string): boolean {
  if (!tabUrl) return false;
  // IEEE Xplore `stamp.jsp` renders an HTML wrapper around a full-page `stampPDF/getPDF.jsp` iframe.
  return /^https?:\/\/ieeexplore\.ieee\.org\/stamp\/stamp\.jsp/i.test(tabUrl) ||
    /^https?:\/\/ieeexplore\.ieee\.org\/stampPDF\/getPDF\.jsp/i.test(frameUrl);
}

/** A PDF arrived in a top-level tab: open it in the reader unless the tab is
 *  watched and has already been handed back once (see `Watch`). */
async function handleMainFramePdf(tabId: number, url: string): Promise<void> {
  if (!(await readerEnabled())) return;
  const st = await loadState();
  await pruneWatches(st);
  const w = st.watches[String(tabId)];
  if (w) {
    if (w.redirects >= 1) return;
    w.redirects++;
    await saveState(st);
  }
  await chrome.tabs.update(tabId, { url: viewerUrl(url) }).catch(() => {});
}

chrome.webRequest.onHeadersReceived.addListener(
  (details) => {
    if (!isPdfResponse(details)) return;
    if (details.type === 'main_frame') {
      void handleMainFramePdf(details.tabId, details.url);
      return;
    }
    if (details.type === 'sub_frame' && details.parentFrameId === 0) {
      void readerEnabled().then(async (on) => {
        if (!on) return;
        const tab = await chrome.tabs.get(details.tabId);
        if (isPdfWrapperTab(tab.url, details.url)) {
          return chrome.tabs.update(details.tabId, { url: viewerUrl(details.url) });
        }
      }).catch(() => {});
    }
  },
  { urls: ['http://*/*', 'https://*/*'], types: ['main_frame', 'sub_frame'] },
  ['responseHeaders'],
);

// Register immediately on every service-worker spin-up, not just on the
// install/startup events (which may not fire after an idle termination).
void applyEnabled();

chrome.runtime.onInstalled.addListener((details) => {
  void applyEnabled();
  if (details.reason === 'install') {
    void chrome.extension.isAllowedFileSchemeAccess().then((ok) => {
      if (!ok) void chrome.tabs.create({ url: chrome.runtime.getURL(VIEWER_PATH) });
    });
  }
  chrome.contextMenus.create({
    id: 'open-in-lumen',
    title: 'Open in sobelpdf',
    contexts: ['link', 'page'],
    targetUrlPatterns: [
      '*://*/*.pdf*',
      '*://arxiv.org/pdf/*',
      '*://*.arxiv.org/pdf/*',
      '*://ieeexplore.ieee.org/stamp/*',
      '*://ieeexplore.ieee.org/stampPDF/*',
    ],
    documentUrlPatterns: ['*://*/*'],
  });
});

chrome.runtime.onStartup.addListener(() => void applyEnabled());

chrome.contextMenus.onClicked.addListener((info) => {
  const url = info.linkUrl || info.pageUrl;
  if (url) chrome.tabs.create({ url: viewerUrl(url) });
});

chrome.commands.onCommand.addListener(async (command) => {
  if (command !== 'open-current-in-reader') return;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab?.url && !tab.url.startsWith(chrome.runtime.getURL(VIEWER_PATH))) {
    chrome.tabs.update(tab.id!, { url: viewerUrl(tab.url) });
  }
});

// Popup / pages ask the worker to open an arbitrary URL in the reader,
// or bypass DNR to open the original URL directly in the browser.
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type === 'open-in-reader' && typeof msg.url === 'string') {
    chrome.tabs.create({ url: viewerUrl(msg.url) });
    sendResponse({ ok: true });
  } else if (msg?.type === 'prepare-fetch' && typeof msg.url === 'string' && typeof msg.referer === 'string') {
    void prepareFetch(msg.url, msg.referer, sender.tab?.id).then(() => sendResponse({ ok: true }));
  } else if (msg?.type === 'reader-opened' && sender.tab?.id != null) {
    // The reader fetched the PDF itself: stop watching this tab.
    void endWatch(sender.tab.id).then(() => sendResponse({ ok: true }));
  } else if (msg?.type === 'switch-to-native' && typeof msg.url === 'string' && sender.tab?.id != null) {
    // The reader was switched off: make sure the redirect rules are gone
    // first, then load the original URL so Chrome's own viewer shows it.
    const tabId = sender.tab.id;
    switchedOffAt = Date.now();
    void applyEnabled()
      .then(() => endWatch(tabId))
      .then(() => chrome.tabs.update(tabId, { url: msg.url }))
      .then(() => sendResponse({ ok: true }), () => sendResponse({ ok: false }));
  } else if (msg?.type === 'open-original-bypass' && typeof msg.url === 'string') {
    void openOriginal(msg.url, sender.tab?.id, msg.auto === true).then(() => sendResponse({ ok: true }));
  }
  return true;
});
