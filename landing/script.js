// Final APK download URL. Every [data-download] link on the page uses this.
// Keep the fallback href values in index.html in sync for visitors without JS.
const DOWNLOAD_URL =
  'https://www.mediafire.com/file/l3ml8tyaajyaxkj/Intern_Track.apk/file';

const downloadLinks = document.querySelectorAll('[data-download]');
if (DOWNLOAD_URL) {
  downloadLinks.forEach((link) => {
    link.href = DOWNLOAD_URL;
  });
}

// Small progressive enhancement: a menu toggle on phones.
// Everything works without JavaScript; the nav simply stays visible.

(function () {
  const header = document.querySelector('.site-header');
  const toggle = document.querySelector('.menu-toggle');
  const menu = document.getElementById('site-menu');

  if (!header || !toggle || !menu) return;

  const setOpen = (open) => {
    header.dataset.open = String(open);
    toggle.setAttribute('aria-expanded', String(open));
    toggle.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
  };

  toggle.addEventListener('click', () => {
    setOpen(header.dataset.open !== 'true');
  });

  menu.querySelectorAll('a').forEach((link) => {
    link.addEventListener('click', () => setOpen(false));
  });

  document.addEventListener('click', (event) => {
    if (header.dataset.open === 'true' && !header.contains(event.target)) {
      setOpen(false);
    }
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && header.dataset.open === 'true') {
      setOpen(false);
      toggle.focus();
    }
  });

  const wide = window.matchMedia('(min-width: 761px)');
  wide.addEventListener('change', (event) => {
    if (event.matches) setOpen(false);
  });
})();
