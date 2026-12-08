# Privacy Policy — sobelpdf

_Last updated: 8 December 2026_

sobelpdf ("the extension") is a PDF reader and annotator for Google Chrome, developed
by Umakanta Maharana. This policy explains what data the extension handles and how.

## Summary

sobelpdf processes your documents **only on your own device**. It does not collect,
sell, share or transmit your personal data or the content of your documents. It has
no analytics, no tracking and no accounts.

## What the extension accesses

- **The PDF documents you open.** When you open a PDF (a web link, a local file you
  allow, or a file you drop into the reader), the extension downloads and displays it
  inside your browser. Document content is processed locally for display, search,
  annotations and read-aloud, and is never sent to the developer or any third party.
- **Web addresses of PDF links.** To open PDFs in the reader, the extension recognises
  navigations to URLs ending in `.pdf`, and checks the response type of pages you open
  so it can also catch PDFs served without `.pdf` in the address. These addresses are
  not stored or transmitted.
- **Sites that need a browser check.** Some publishers (for example ScienceDirect or
  ResearchGate) show a "verify you are human" page before a PDF. When that happens,
  sobelpdf lets the original page load in Chrome so you can pass the check, then opens
  the PDF in the reader. To skip the failed attempt next time, it remembers that
  website's host name (not the full address) until you close Chrome.

When the on/off switch in the toolbar popup is off, sobelpdf leaves every PDF to
Chrome's own viewer and does none of the above.

## What the extension stores

All of this is stored using Chrome's extension storage (`chrome.storage`) on your
device:

- your settings (the on/off switch, theme, shortcuts, read-aloud preferences, and so
  on), including whether this computer was fast enough for the AI voice
- your annotations (highlights, notes, drawings, text boxes, images you add as stamps),
  linked to an anonymous fingerprint of each document

The **recent files** list on the reader's home screen is kept in the browser's
IndexedDB storage on your device: each document's name, its web address (for links),
the page you reached, when you last opened it, and a small picture of its first page.
For a file from your computer it keeps the browser's permission to reopen that file,
or, where that isn't possible, a copy of files up to 60 MB. You can remove entries,
clear the list, or turn recent files off in Settings.

The same reader is available as a web app at `sobelpdf.stirixo.com/app/`. It stores
the same data in the browser's IndexedDB storage for that site, never uploads your
files, and loads no analytics or third-party scripts. The Android app is the same web
app in a native shell: it keeps the same data in the app's private storage, asks for no
permissions beyond internet access, and saves PDFs you download into your Downloads
folder. See the full policy on the website.

If you turn on **sync** in the extension's settings, Chrome syncs your settings through
your own Google account, using Chrome's built-in sync. The developer has no access to
this data. You can delete everything at any time by removing the extension or using
"Reset" in the reader's settings panel.

Host names of sites that needed a browser check are kept only in Chrome's temporary
session storage and are cleared when Chrome closes.

## Network requests

The extension makes no network requests of its own, with one exception:

- **AI voice model (optional, opt-in).** Only when you press *Use Free TTS AI* on the
  read-aloud bar (or turn it on in Settings), the extension downloads the open-source Kokoro-82M voice model from Hugging
  Face (`huggingface.co`). This is a data file, not executable code. No document
  content or personal data is sent with the request. The model is cached in your browser
  for offline use afterwards. Hugging Face's own privacy policy applies to that download.
  If you never turn the AI voice on, this download never happens, and read-aloud uses
  your browser's built-in voices.

PDFs you open from the web are fetched from the website that hosts them, exactly as your
browser would fetch them without the extension. Some publishers only serve a PDF to a
request that says which page it came from, so when sobelpdf fetches a PDF it sends that
page's address in the standard `Referer` header, the same value Chrome itself would
send. This goes only to the website hosting the PDF.

## Permissions

- **storage / unlimitedStorage:** saves your settings and annotations, and caches the
  voice model, on your device.
- **declarativeNetRequest:** opens `.pdf` links in the sobelpdf viewer, lets a site's
  browser check load normally, and adds the `Referer` header described above to the
  reader's own PDF requests.
- **webRequest:** recognises PDFs whose address doesn't end in `.pdf` (from the
  response's content type) and the moment a browser check hands over the real PDF. It
  only reads response headers, never page content.
- **contextMenus:** adds "Open in sobelpdf" to the right-click menu.
- **Host access to all sites:** needed to open and read PDFs from whichever website you
  view them on.

## Children

The extension is not directed at children and collects no data from anyone.

## Changes

If this policy changes, the updated version will be published at the same address,
with a new "Last updated" date.

## Contact

Umakanta Maharana — umakantamaharana70@gmail.com
