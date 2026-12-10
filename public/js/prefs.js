/**
 * Preferências visuais do usuário (salvas neste navegador): tema e papel de parede.
 * O tema inicial é aplicado antes da pintura por /js/theme.js, que usa a mesma chave.
 */
const KEY = 'ruvolo-prefs';

export const WALLPAPERS = [
  { id: 'classic', name: 'Clássico', light: '#efeae2', dark: '#0c1715' },
  { id: 'ruvolo', name: 'Verde Ruvolo', light: '#d7ebe5', dark: '#0e2421' },
  { id: 'mint', name: 'Menta', light: '#dcf1e2', dark: '#10251a' },
  { id: 'sky', name: 'Azul', light: '#d9e7f3', dark: '#0f1c29' },
  { id: 'lavender', name: 'Lavanda', light: '#e5dff3', dark: '#1a1628' },
  { id: 'rose', name: 'Rosé', light: '#f3dfe3', dark: '#29161b' },
  { id: 'sand', name: 'Areia', light: '#f1e6d0', dark: '#272013' },
  { id: 'gray', name: 'Cinza', light: '#e3e6e7', dark: '#15191b' },
  { id: 'graphite', name: 'Grafite', light: '#c9d0d2', dark: '#090b0c' },
];

const DEFAULTS = { theme: 'auto', wallpaper: 'classic', doodles: true, sound: true };

export function getPrefs() {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) || '{}') };
  } catch {
    return { ...DEFAULTS };
  }
}

export function setPrefs(patch) {
  const next = { ...getPrefs(), ...patch };
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    /* modo privado: vale só nesta sessão */
  }
  applyPrefs(next);
  return next;
}

const darkQuery = window.matchMedia('(prefers-color-scheme: dark)');
export const isDark = (prefs = getPrefs()) => prefs.theme === 'dark' || (prefs.theme === 'auto' && darkQuery.matches);

/* ----------------------------------------------------------------------------
 * Desenhos do fundo: copos, taças e xícaras em traço fino, como um papel de
 * parede de aplicativo de mensagens. Cada ícone é desenhado numa caixa 24×24.
 * ------------------------------------------------------------------------- */
const GLASSES = {
  wine: '<path d="M7 3h10c0 5-2 8.5-5 8.5S7 8 7 3z"/><path d="M7.5 6.3h9"/><path d="M12 11.5V20M8.5 20.5h7"/>',
  flute: '<path d="M9.5 2.5h5l-.6 8.2a1.9 1.9 0 0 1-3.8 0z"/><path d="M12 12.6v7.9M9.5 20.8h5"/><circle cx="12" cy="6.3" r=".45"/><circle cx="12.9" cy="8.6" r=".4"/>',
  tumbler: '<path d="M6 4h12l-1.6 16H7.6z"/><path d="M6.6 10h10.8"/><rect x="9" y="12.2" width="3.2" height="3.2" rx=".7"/>',
  mug: '<path d="M5 8h11v8a4 4 0 0 1-4 4H9a4 4 0 0 1-4-4z"/><path d="M16 10.5h1.5a2.5 2.5 0 0 1 0 5H16"/><path d="M8.5 2.8c-.7 1 .7 1.8 0 2.8M12 2.8c-.7 1 .7 1.8 0 2.8"/>',
  martini: '<path d="M4 4h16l-8 8.5z"/><path d="M12 12.5v8M8.5 20.8h7"/><circle cx="10.2" cy="7" r="1.1"/><path d="M11 6.2 14.2 3"/>',
  juice: '<path d="M7 7h10l-1.3 13H8.3z"/><path d="M13.2 7l1.8-5h2.6"/><path d="M7.4 11h9.2"/>',
  teacup: '<path d="M4 9h12v2.5a6 6 0 0 1-12 0z"/><path d="M16 10h1.6a2 2 0 0 1 0 4h-2.1"/><path d="M3 20.5h14"/>',
  beer: '<path d="M6 6h9v13a1.5 1.5 0 0 1-1.5 1.5h-6A1.5 1.5 0 0 1 6 19z"/><path d="M15 9h2a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2h-2"/><path d="M6 6.2a2.2 2.2 0 0 1 3-2.4 2.4 2.4 0 0 1 4.3.4A1.9 1.9 0 0 1 15 6.2"/><path d="M9 10v7M12 10v7"/>',
  cheers:
    '<g transform="rotate(-16 7 12)"><path d="M4.5 2.5h5l-.6 8.2a1.9 1.9 0 0 1-3.8 0z"/><path d="M7 12.6v7.9M4.5 20.8h5"/></g>' +
    '<g transform="rotate(16 17 12)"><path d="M14.5 2.5h5l-.6 8.2a1.9 1.9 0 0 1-3.8 0z"/><path d="M17 12.6v7.9M14.5 20.8h5"/></g>' +
    '<path d="M12 0v1.6M9.8.8l.8 1.2M14.2.8l-.8 1.2"/>',
};

// [ícone, x, y, rotação, escala] num bloco de 260×260 que se repete
const LAYOUT = [
  ['wine', 14, 10, -14, 1.15],
  ['mug', 84, 30, 8, 1.0],
  ['flute', 152, 6, 18, 1.1],
  ['teacup', 214, 34, -6, 1.0],
  ['tumbler', 40, 80, 10, 1.0],
  ['cheers', 112, 92, -4, 1.15],
  ['martini', 190, 98, 14, 1.05],
  ['juice', 6, 150, -10, 1.0],
  ['beer', 72, 160, 6, 1.0],
  ['wine', 146, 168, 22, 1.0],
  ['mug', 214, 166, -12, 0.95],
  ['flute', 34, 214, -20, 1.0],
  ['teacup', 104, 226, 4, 0.95],
  ['tumbler', 176, 222, -8, 0.95],
];
const DOTS = [[66, 12], [132, 58], [246, 140], [26, 128], [124, 150], [196, 60], [90, 206], [236, 238], [160, 134], [54, 250]];

function doodleSvg(stroke) {
  const icons = LAYOUT.map(
    ([name, x, y, rot, s]) => `<g transform="translate(${x} ${y}) scale(${(s * 1.25).toFixed(3)}) rotate(${rot} 12 12)">${GLASSES[name]}</g>`,
  ).join('');
  const dots = DOTS.map(([x, y], i) => (i % 2 ? `<circle cx="${x}" cy="${y}" r="1.6"/>` : `<path d="M${x - 3} ${y}h6M${x} ${y - 3}v6"/>`)).join('');
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="260" height="260" viewBox="0 0 260 260">` +
    `<g fill="none" stroke="${stroke}" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round">${icons}${dots}</g></svg>`
  );
}

const cache = new Map();
export function doodleUrl(dark) {
  const stroke = dark ? 'rgba(255,255,255,0.075)' : 'rgba(46,58,52,0.14)';
  if (!cache.has(stroke)) cache.set(stroke, `url("data:image/svg+xml,${encodeURIComponent(doodleSvg(stroke))}")`);
  return cache.get(stroke);
}

export function wallpaperColor(id, dark) {
  const w = WALLPAPERS.find((x) => x.id === id) || WALLPAPERS[0];
  return dark ? w.dark : w.light;
}

export function applyPrefs(prefs = getPrefs()) {
  const dark = isDark(prefs);
  const root = document.documentElement;
  root.dataset.theme = dark ? 'dark' : 'light';
  root.style.setProperty('--wp-color', wallpaperColor(prefs.wallpaper, dark));
  root.style.setProperty('--wp-image', prefs.doodles ? doodleUrl(dark) : 'none');
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#16201f' : '#ffffff');
}

darkQuery.addEventListener?.('change', () => {
  if (getPrefs().theme === 'auto') applyPrefs();
});
