// Applies the stored theme before first paint so the UI doesn't flash the wrong mode.
// External file (not inline) so the strict script-src 'self' CSP allows it.
(function () {
  var theme = localStorage.getItem('theme') || 'system';
  var dark = theme === 'dark' || (theme === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.classList.toggle('dark', dark);
})();
