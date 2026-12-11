# InternTrack landing page

Static APK download page for the Android preview build. No framework, no build
step: `index.html`, `styles.css`, `script.js`, and `assets/`.

## Local preview

Open `landing/index.html` directly, or serve the folder:

```bash
npx serve landing
```

## Deploy to Vercel (dashboard)

1. Push the landing page to GitHub.
2. Go to <https://vercel.com/new> and import this repository.
3. Set **Root Directory** to `landing`.
4. Set **Framework Preset** to `Other`.
5. Leave **Build Command**, **Output Directory**, and **Install Command** empty.
6. Deploy. Vercel serves the static files and picks up `landing/vercel.json`.

The Vercel project `interntrack_landing` (root directory `landing`) serves
`https://interntrack-james.vercel.app`. The four absolute URLs in `index.html`
(`canonical`, `og:url`, `og:image`, `twitter:image`), plus `robots.txt` and
`sitemap.xml`, already use that domain. If Vercel assigns a different domain,
update all six.

## Deploy with the Vercel CLI

```bash
cd landing
npx vercel@latest login
npx vercel@latest --prod
```

Answer the prompts with the personal scope, project name `interntrack_landing`,
and the current directory. Run the command from `landing/` so Vercel treats it
as the project root, not the Expo app.

## Point the buttons at the APK

The download buttons already use the MediaFire share link. To change the APK,
edit `DOWNLOAD_URL` at the top of `landing/script.js` and keep the fallback
`href` values in `index.html` in sync:

```js
const DOWNLOAD_URL = 'https://www.mediafire.com/file/.../Intern_Track.apk/file';
```

Every `[data-download]` link picks it up. Redeploy (push to the production
branch, or run the CLI again).

## After deploying

- Open the site on a phone and test the menu, anchor links, and download button.
- Confirm `https://<domain>/og-image.png` loads for link previews.
- Check `https://<domain>/robots.txt` and `https://<domain>/sitemap.xml`.
- Upload the same APK to MediaFire and install it over an existing build to
  confirm local records survive.

## Files

| File | Purpose |
| --- | --- |
| `index.html` | Page content, metadata, social preview tags |
| `styles.css` | Charcoal and purple visual system, responsive layout |
| `script.js` | Mobile menu, download URL override |
| `vercel.json` | Clean URLs, security headers, asset caching |
| `assets/og-image.png` | 1200×630 social preview |
| `assets/icon*.png` | Header mark, favicon, touch icon |
| `robots.txt`, `sitemap.xml`, `site.webmanifest` | Search and install metadata |
