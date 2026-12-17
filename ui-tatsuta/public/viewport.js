// Keeps the composer clear of Android's system navigation bar.
// Sets --app-h from the visual viewport and flags Android so CSS can add a bottom gap
// when env(safe-area-inset-bottom) is reported as 0 (common in Chrome / PWAs).
(() => {
  const root = document.documentElement;
  if (/Android/i.test(navigator.userAgent)) root.classList.add('android');
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  if (standalone) root.classList.add('standalone');
  const apply = () => {
    const vv = window.visualViewport;
    const h = Math.round(vv ? vv.height : window.innerHeight);
    if (h > 0) root.style.setProperty('--app-h', h + 'px');
  };
  apply();
  window.addEventListener('resize', apply);
  window.addEventListener('orientationchange', apply);
  if (window.visualViewport) visualViewport.addEventListener('resize', apply);
})();
