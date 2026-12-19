// Tema tercihlerini ilk boyamadan önce uygular. Yalnızca yerel tercihleri okur; ağ isteği yapmaz.
(function () {
  try {
    var prefs = {};
    try {
      prefs = JSON.parse(localStorage.getItem('hp-prefs') || '{}') || {};
    } catch {
      prefs = {};
    }
    var theme = prefs.theme === 'dark' || prefs.theme === 'light' || prefs.theme === 'system' ? prefs.theme : 'light';
    var resolved = theme;
    if (theme === 'system') {
      resolved = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    }
    var palettes = ['yesil', 'mavi', 'lacivert', 'turuncu', 'bordo', 'notr'];
    var palette = palettes.indexOf(prefs.palette) >= 0 ? prefs.palette : 'yesil';
    var densities = ['rahat', 'normal', 'siki'];
    var density = densities.indexOf(prefs.density) >= 0 ? prefs.density : 'normal';
    var root = document.documentElement;
    root.setAttribute('data-theme', resolved);
    root.setAttribute('data-palette', palette);
    root.setAttribute('data-density', density);
  } catch {
    // Tercihler okunamazsa varsayılanlar HTML üzerinde kalır.
  }
})();
