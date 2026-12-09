const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ESC[c]);

/** Remove acentos e coloca em minúsculas, para buscas. */
export const norm = (s) =>
  String(s ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase();

export function initials(name = '') {
  const words = String(name).trim().split(/\s+/).filter((w) => /^\p{L}/u.test(w));
  if (!words.length) return '?';
  if (words.length === 1) {
    const w = words[0];
    const consonant = [...w.slice(1)].find((c) => /\p{L}/u.test(c) && !/[aeiouáéíóúâêôãõàü]/i.test(c));
    return (w[0] + (consonant || w[1] || '')).toUpperCase();
  }
  return (words[0][0] + words[words.length - 1][0]).toUpperCase();
}

export const firstName = (name = '') => String(name).trim().split(/\s+/)[0] || name;

export const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);

const pad = (n) => String(n).padStart(2, '0');
export const time = (iso) => {
  const d = new Date(iso);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
export const dayDiff = (iso) => Math.round((startOfDay(new Date()) - startOfDay(new Date(iso))) / 864e5);
export const dayKey = (iso) => startOfDay(new Date(iso)).getTime();

const WEEK_SHORT = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
const WEEK = ['Domingo', 'Segunda-feira', 'Terça-feira', 'Quarta-feira', 'Quinta-feira', 'Sexta-feira', 'Sábado'];

export function listTime(iso) {
  if (!iso) return '';
  const diff = dayDiff(iso);
  if (diff <= 0) return time(iso);
  if (diff === 1) return 'Ontem';
  if (diff < 7) return WEEK_SHORT[new Date(iso).getDay()];
  return new Date(iso).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: '2-digit' });
}

export function dayLabel(iso) {
  const diff = dayDiff(iso);
  if (diff <= 0) return 'Hoje';
  if (diff === 1) return 'Ontem';
  if (diff < 7) return WEEK[new Date(iso).getDay()];
  return new Date(iso).toLocaleDateString('pt-BR', { day: 'numeric', month: 'long', year: 'numeric' });
}

export function lastSeen(iso) {
  if (!iso) return 'offline';
  const diff = dayDiff(iso);
  if (diff <= 0) return `visto por último hoje às ${time(iso)}`;
  if (diff === 1) return `visto por último ontem às ${time(iso)}`;
  const d = new Date(iso);
  return `visto por último em ${pad(d.getDate())}/${pad(d.getMonth() + 1)} às ${time(iso)}`;
}

export function fileSize(bytes = 0) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1).replace('.', ',')} MB`;
}

export function fileExt(name = '') {
  const m = /\.([a-z0-9]{1,6})$/i.exec(name);
  return m ? m[1].toUpperCase() : 'ARQUIVO';
}

/** Escapa o texto e transforma URLs em links clicáveis. */
export function linkify(text = '') {
  const re = /https?:\/\/[^\s<>"']+/g;
  let out = '';
  let last = 0;
  let m;
  while ((m = re.exec(text))) {
    const url = m[0].replace(/[.,;:!?)\]]+$/, '');
    out += esc(text.slice(last, m.index));
    out += `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(url)}</a>`;
    last = m.index + url.length;
    re.lastIndex = last;
  }
  return out + esc(text.slice(last));
}

export const isMobile = () => window.matchMedia('(max-width: 767px)').matches;
