/**
 * site.js — the site's own script (theme, menu, links). It sets no cookies itself and loads nothing from a CDN; site analytics
 *   come only from the Google Tag Manager snippet in each page's <head>.
 *
 * ▶ Edit SITE below when links change (Web Store URL after approval, sponsor pages).
 *   Anything left empty is hidden or falls back gracefully, so the site never shows a
 *   dead link.
 */
const SITE = {
  // Chrome Web Store listing, e.g. 'https://chromewebstore.google.com/detail/sobelpdf/<id>'
  storeUrl: 'https://chromewebstore.google.com/detail/sobelpdf/bagbnlcfddpjngkpmbhbmbfmpfoindnl',
  // Optional direct download of the packaged extension (for "Load unpacked"), e.g.
  // '/downloads/sobelpdf-1.0.0.zip'. Leave empty to hide the manual-install option.
  zipUrl: '',
  contact: 'stirixoofficial@gmail.com',
  // Sponsor / donation pages. Empty ones are hidden.
  sponsor: {
    github: '',      // https://github.com/sponsors/<you>
    coffee: '',      // https://buymeacoffee.com/<you>
    kofi: '',        // https://ko-fi.com/<you>
    upi: '',         // UPI ID shown as text, e.g. 'name@bank'
  },
};

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];

/* ---- Theme (remembered locally; follows the system until you choose) ---- */
const root = document.documentElement;
const saved = localStorage.getItem('theme');
if (saved) root.dataset.theme = saved;
function currentTheme() {
  return root.dataset.theme || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
}
function paintThemeBtn() {
  const b = $('.theme-btn');
  if (!b) return;
  const dark = currentTheme() === 'dark';
  b.innerHTML = dark
    ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>'
    : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>';
  b.setAttribute('aria-label', dark ? 'Switch to light theme' : 'Switch to dark theme');
}
document.addEventListener('click', (e) => {
  if (e.target.closest('.theme-btn')) {
    const next = currentTheme() === 'dark' ? 'light' : 'dark';
    root.dataset.theme = next;
    localStorage.setItem('theme', next);
    paintThemeBtn();
  }
  if (e.target.closest('.menu-btn')) {
    const nav = $('.nav');
    nav.classList.toggle('open');
    e.target.closest('.menu-btn').setAttribute('aria-expanded', String(nav.classList.contains('open')));
  }
});
paintThemeBtn();

/* ---- Install links ---- */
$$('[data-store-link]').forEach((a) => {
  if (SITE.storeUrl) {
    a.href = SITE.storeUrl;
    a.target = '_blank';
    a.rel = 'noopener';
  } else {
    // Not on the store yet: point at the install section and say so.
    a.href = '/#install';
    const label = a.querySelector('[data-label]');
    if (label && a.dataset.pendingLabel) label.textContent = a.dataset.pendingLabel;
  }
});
$$('[data-store-only]').forEach((el) => (el.hidden = !SITE.storeUrl));
$$('[data-store-pending]').forEach((el) => (el.hidden = !!SITE.storeUrl));
$$('[data-zip-link]').forEach((a) => (a.href = SITE.zipUrl));
$$('[data-zip-only]').forEach((el) => (el.hidden = !SITE.zipUrl));

/* ---- Contact + sponsor links ---- */
$$('[data-contact]').forEach((a) => {
  const subject = a.dataset.subject ? `?subject=${encodeURIComponent(a.dataset.subject)}` : '';
  a.href = `mailto:${SITE.contact}${subject}`;
  if (!a.textContent.trim()) a.textContent = SITE.contact;
});
$$('[data-sponsor]').forEach((el) => {
  const v = SITE.sponsor[el.dataset.sponsor];
  if (!v) { el.hidden = true; return; }
  if (el.tagName === 'A') { el.href = v; el.target = '_blank'; el.rel = 'noopener'; }
  const out = el.querySelector('[data-value]');
  if (out) out.textContent = v;
});
const anySponsor = Object.values(SITE.sponsor).some(Boolean);
$$('[data-sponsor-none]').forEach((el) => (el.hidden = anySponsor));

/* ---- Copy buttons ---- */
document.addEventListener('click', async (e) => {
  const btn = e.target.closest('.copy-btn');
  if (!btn) return;
  const text = btn.dataset.copy || btn.previousElementSibling?.textContent || '';
  try {
    await navigator.clipboard.writeText(text.trim());
    const old = btn.textContent;
    btn.textContent = 'Copied';
    btn.classList.add('done');
    setTimeout(() => { btn.textContent = old; btn.classList.remove('done'); }, 1400);
  } catch { /* clipboard blocked: the text is still selectable */ }
});

/* ---- Feedback form → pre-filled email (static site, nothing is sent anywhere else) ---- */
$$('form.feedback').forEach((form) => {
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const d = new FormData(form);
    const kind = d.get('kind') || 'Suggestion';
    const title = (d.get('title') || '').toString().trim();
    const lines = [
      (d.get('message') || '').toString().trim(),
      '',
      '---',
      `Type: ${kind}`,
      d.get('name') ? `Name: ${d.get('name')}` : '',
      `Browser: ${navigator.userAgent}`,
    ].filter((l, i) => l !== '' || i === 1);
    const subject = `[sobelpdf] ${kind}${title ? ': ' + title : ''}`;
    location.href = `mailto:${SITE.contact}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(lines.join('\n'))}`;
    const note = form.querySelector('.form-status');
    if (note) note.hidden = false;
  });
});

/* ---- Guide: highlight the section you're reading in the table of contents ---- */
const tocLinks = $$('.toc a[href^="#"]');
if (tocLinks.length && 'IntersectionObserver' in window) {
  const byId = new Map(tocLinks.map((a) => [a.getAttribute('href').slice(1), a]));
  const io = new IntersectionObserver((entries) => {
    entries.forEach((en) => {
      if (!en.isIntersecting) return;
      tocLinks.forEach((a) => a.classList.remove('active'));
      byId.get(en.target.id)?.classList.add('active');
    });
  }, { rootMargin: '-80px 0px -70% 0px' });
  byId.forEach((_, id) => { const s = document.getElementById(id); if (s) io.observe(s); });
}

/* ---- Gentle reveal on scroll ---- */
if ('IntersectionObserver' in window) {
  const io = new IntersectionObserver((entries) => {
    entries.forEach((en) => { if (en.isIntersecting) { en.target.classList.add('in'); io.unobserve(en.target); } });
  }, { rootMargin: '0px 0px -8% 0px' });
  $$('.reveal').forEach((el) => io.observe(el));
} else {
  $$('.reveal').forEach((el) => el.classList.add('in'));
}

$$('[data-year]').forEach((el) => (el.textContent = new Date().getFullYear()));
