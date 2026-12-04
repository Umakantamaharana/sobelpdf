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
 *  - Provide a context-menu + command to open the current tab's PDF in sobelpdf.
 *  - Open URLs in the reader on request from the popup.
 */

const VIEWER_PATH = 'src/viewer/viewer.html';
const PDF_RULE_ID = 1001;
const EXTENSIONLESS_RULE_IDS = [1002, 1003];

function normalizePdfUrl(url: string): string {
  return url.replace(
    /^(https?:\/\/ieeexplore\.ieee\.org)\/stamp\/stamp\.jsp/i,
    '$1/stampPDF/getPDF.jsp',
  );
}

function viewerUrl(fileUrl: string): string {
  return chrome.runtime.getURL(VIEWER_PATH) + '?file=' + encodeURIComponent(normalizePdfUrl(fileUrl));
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
          // http(s) and file:// PDFs. file:// also needs "Allow access to file
          // URLs" enabled on the extension card.
          regexFilter: '^(https?|file)://.*\\.pdf([?#].*)?$',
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

chrome.webRequest.onHeadersReceived.addListener(
  (details) => {
    if (!isPdfResponse(details)) return;
    if (details.type === 'main_frame') {
      void chrome.tabs.update(details.tabId, { url: viewerUrl(details.url) }).catch(() => {});
      return;
    }
    if (details.type === 'sub_frame' && details.parentFrameId === 0) {
      void chrome.tabs.get(details.tabId).then((tab) => {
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
void installPdfRedirectRule();

chrome.runtime.onInstalled.addListener(() => {
  void installPdfRedirectRule();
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

chrome.runtime.onStartup.addListener(() => void installPdfRedirectRule());

chrome.contextMenus.onClicked.addListener((info) => {
  const url = info.linkUrl || info.pageUrl;
  if (url) chrome.tabs.create({ url: viewerUrl(url) });
});

chrome.commands.onCommand.addListener(async (command) => {
  if (command !== 'open-current-in-reader') return;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab?.url) chrome.tabs.update(tab.id!, { url: viewerUrl(tab.url) });
});

// Popup / pages ask the worker to open an arbitrary URL in the reader.
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === 'open-in-reader' && typeof msg.url === 'string') {
    chrome.tabs.create({ url: viewerUrl(msg.url) });
    sendResponse({ ok: true });
  }
  return true;
});
