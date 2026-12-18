// Classic script in <head>, so the first paint already has the chosen theme (the CSP forbids inline scripts).
(() => {
  const LAUNCH = 'tatsuta-launch-theme';
  const dark = matchMedia('(prefers-color-scheme: dark)');
  const apply = theme => {
    if (typeof theme !== 'string') {
      try { theme = JSON.parse(localStorage.getItem('tatsuta-settings'))?.theme; } catch { theme = 'auto'; }
    }
    // Inside xangi, "auto" follows xangi's own theme (xangi's extension UI guide: same-origin
    // localStorage "xangi-theme", light/dark/system). An explicit light/dark here still wins.
    if (theme !== 'light' && theme !== 'dark' && window.self !== window.top) {
      try { theme = localStorage.getItem('xangi-theme') || theme; } catch { /* private mode */ }
    }
    const resolved = theme === 'light' || theme === 'dark' ? theme : dark.matches ? 'dark' : 'light';
    const root = document.documentElement;
    const color = resolved === 'dark' ? '#1f1d1a' : '#faf9f5';
    root.dataset.theme = resolved;
    // Painted before style.css has loaded, so the launch never flashes white.
    root.style.backgroundColor = color;
    root.style.colorScheme = resolved;
    for (const meta of document.querySelectorAll('meta[name="theme-color"]')) meta.setAttribute('content', color);
    document.querySelector('meta[name="color-scheme"]')?.setAttribute('content', resolved);
    // The launch screen is drawn from the manifest, so ask for the one matching this theme.
    // Chrome rewrites an installed app when background_color changes, so there "auto" keeps the
    // colour it was installed with. Only an explicit light/dark setting changes it.
    let launch = resolved;
    try {
      const installed = matchMedia('(display-mode: standalone)').matches;
      if (installed && theme !== 'light' && theme !== 'dark') launch = localStorage.getItem(LAUNCH) || resolved;
      localStorage.setItem(LAUNCH, launch);
    } catch { /* private mode */ }
    const manifest = document.querySelector('link[rel="manifest"]');
    const href = '/manifest.webmanifest?theme=' + launch;
    if (manifest && manifest.getAttribute('href') !== href) manifest.setAttribute('href', href);
  };
  dark.addEventListener?.('change', () => apply());
  addEventListener('storage', () => apply());
  window.applyTheme = apply;
  apply();
})();
