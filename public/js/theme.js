// Aplica o tema salvo antes da primeira pintura (evita "piscar" claro ao abrir no modo noturno).
(function () {
  var theme = 'auto';
  try {
    theme = JSON.parse(localStorage.getItem('ruvolo-prefs') || '{}').theme || 'auto';
  } catch (e) {}
  var dark = theme === 'dark' || (theme === 'auto' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
})();
