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

The project name `interntrack-apk` gives `https://interntrack-apk.vercel.app`
if that name is still available (`interntrack.vercel.app` is already taken).
If Vercel assigns a different domain, update the four absolute URLs in
`index.html` (`canonical`, `og:url`, `og:image`, `twitter:image`), plus
`robots.txt` and `sitemap.xml`.

## Deploy with the Vercel CLI

```bash
cd landing
npx vercel@latest login
npx vercel@latest --prod
```

Answer the prompts with the personal scope, project name `interntrack-apk`, and
the current directory. Run the command from `landing/` so Vercel treats it as
the project root, not the Expo app.

## Point the buttons at the APK

The download buttons currently fall back to the EAS build page. After uploading
the APK to MediaFire, paste the share link into `DOWNLOAD_URL` at the top of
`landing/script.js`:

```js
const DOWNLOAD_URL = 'https://www.mediafire.com/file/.../InternTrack-2.1.1.apk/file';
```

Every `[data-download]` link picks it up. Redeploy (push, or run the CLI again).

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
