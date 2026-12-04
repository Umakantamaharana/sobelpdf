# sobelpdf website — sobelpdf.stirixo.com

A plain static site: HTML + one CSS file + one small script. No build step, no
framework, no cookies, analytics or third-party requests.

```
index.html       Home: features, install, privacy, FAQ
guide.html       User guide + keyboard shortcuts + troubleshooting
support.html     Sponsor tiers, sponsor wall, suggestion / bug form, contact
privacy.html     Privacy policy (use this URL in the Chrome Web Store listing)
changelog.html   Release notes
404.html         Not-found page
assets/          style.css, site.js, logo, og.png (link preview)
CNAME            sobelpdf.stirixo.com (GitHub Pages)
robots.txt, sitemap.xml, site.webmanifest, favicon.png
```

## Things to edit

All links that change live at the top of `assets/site.js`, in `SITE`:

- `storeUrl`: paste the Chrome Web Store link once the extension is approved. Every
  "Add to Chrome" button switches from "Coming soon" to the store automatically.
- `zipUrl`: optional download for manual installs (shows the manual-install steps).
- `sponsor.github / coffee / kofi / upi`: sponsor links; empty ones are hidden. With
  none set, the page asks sponsors to email.
- `contact`: the contact address.

The header and footer are repeated in each HTML file; change all six if you edit them.
For a new release, add a section to `changelog.html` and update the `sitemap.xml` dates.
The logo images come from `brand/build.mjs` (`node brand/build.mjs` from the repo root).

## Preview locally

```bash
cd website && python3 -m http.server 8080   # open http://localhost:8080
```

## Host it

Any static host works. Point it at the `website/` folder (or the repo root, if the
site has its own repo).

- **Vercel:** Add New → Project → import the repo → Framework preset: **Other**, no
  build command, output directory: the folder containing `index.html` (`.` for a
  site-only repo). Then Settings → Domains → add `sobelpdf.stirixo.com`; Vercel shows
  the DNS record to add (a `CNAME` to `cname.vercel-dns.com`). `CNAME` is only used by
  GitHub Pages and is ignored elsewhere.

- **Cloudflare Pages** (free, works with private repos): New project → connect the repo
  → build command: none, output directory: `website`. Then Custom domains → add
  `sobelpdf.stirixo.com`.
- **Netlify** (free, private repos OK): base directory `website`, no build command, then
  add the custom domain.
- **GitHub Pages:** needs a public repo, or a paid plan for private ones. Publish the
  `website/` folder (for example with an Actions workflow); `CNAME` sets the domain.

**DNS** at your stirixo.com registrar: add a `CNAME` record with name `sobelpdf` and
value = the target your host gives you (e.g. `<project>.pages.dev`,
`<site>.netlify.app` or `<user>.github.io`). Turn on HTTPS in the host's settings once
the domain verifies.
