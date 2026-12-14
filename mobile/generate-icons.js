/**
 * Gera o ícone e a tela de abertura do app Android a partir da marca "R" da Ruvolo.
 * Usa o sharp do projeto principal:  node generate-icons.js
 */
const fs = require('node:fs');
const path = require('node:path');
const sharp = require(require.resolve('sharp', { paths: [path.resolve(__dirname, '..')] }));

const res = path.join(__dirname, 'android/app/src/main/res');
const TEAL = '#1b7471';
const gradient = `<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
  <stop offset="0" stop-color="#2a8c86"/><stop offset="0.5" stop-color="#1b7471"/><stop offset="1" stop-color="#0f4f4d"/></linearGradient></defs>`;
const letter = (cx, cy, size) =>
  `<text x="${cx}" y="${cy + size * 0.34}" text-anchor="middle" font-family="Georgia, 'Times New Roman', serif" font-weight="700" font-size="${size}" fill="#fff">R</text>`;

// Ícone completo (quadrado arredondado ou círculo), para Androids antigos
const legacy = (round) => `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">${gradient}
  ${round ? '<circle cx="256" cy="256" r="256" fill="url(#g)"/>' : '<rect width="512" height="512" rx="112" fill="url(#g)"/>'}
  ${letter(256, 256, 300)}</svg>`;
// Ícone adaptável: só a letra, centralizada na área segura (66% do quadro de 108 dp)
const foreground = `<svg xmlns="http://www.w3.org/2000/svg" width="432" height="432" viewBox="0 0 432 432">${letter(216, 216, 190)}</svg>`;
// Tela de abertura
const splash = (w, h) => {
  const s = Math.min(w, h) * 0.28;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${gradient}
  <rect width="${w}" height="${h}" fill="${TEAL}"/>
  <rect x="${w / 2 - s / 2}" y="${h / 2 - s / 2}" width="${s}" height="${s}" rx="${s * 0.22}" fill="url(#g)" stroke="#ffffff33" stroke-width="${s * 0.02}"/>
  ${letter(w / 2, h / 2, s * 0.6)}</svg>`;
};

// Ícone da barra de notificações: o Android usa só o formato (branco sobre transparente)
const statusIcon = `<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96" viewBox="0 0 96 96">
  <defs><mask id="m"><rect width="96" height="96" fill="#fff"/>
  <text x="48" y="63" text-anchor="middle" font-family="Georgia, serif" font-weight="700" font-size="50" fill="#000">R</text></mask></defs>
  <path mask="url(#m)" d="M48 6C24.8 6 6 23.4 6 45c0 9.6 3.7 18.4 9.9 25.2L12 88l18.6-8.3C35.9 82.5 41.8 84 48 84c23.2 0 42-17.4 42-39S71.2 6 48 6z" fill="#fff"/></svg>`;

const densities = { mdpi: 1, hdpi: 1.5, xhdpi: 2, xxhdpi: 3, xxxhdpi: 4 };

(async () => {
  for (const [name, scale] of Object.entries(densities)) {
    const dir = path.join(res, `mipmap-${name}`);
    const icon = Math.round(48 * scale);
    const fg = Math.round(108 * scale);
    await sharp(Buffer.from(legacy(false))).resize(icon, icon).png().toFile(path.join(dir, 'ic_launcher.png'));
    await sharp(Buffer.from(legacy(true))).resize(icon, icon).png().toFile(path.join(dir, 'ic_launcher_round.png'));
    await sharp(Buffer.from(foreground)).resize(fg, fg).png().toFile(path.join(dir, 'ic_launcher_foreground.png'));
    // Ícone pequeno da notificação (silhueta branca, 24 dp)
    const small = Math.round(24 * scale);
    const drawable = path.join(res, `drawable-${name}`);
    fs.mkdirSync(drawable, { recursive: true });
    await sharp(Buffer.from(statusIcon)).resize(small, small).png().toFile(path.join(drawable, 'ic_stat_ruvolo.png'));
  }
  fs.writeFileSync(
    path.join(res, 'values/ic_launcher_background.xml'),
    `<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="ic_launcher_background">${TEAL.toUpperCase()}</color>\n</resources>\n`,
  );
  // Substitui todas as telas de abertura existentes, mantendo o tamanho de cada uma
  for (const dir of fs.readdirSync(res).filter((d) => d.startsWith('drawable'))) {
    const file = path.join(res, dir, 'splash.png');
    if (!fs.existsSync(file)) continue;
    const { width, height } = await sharp(file).metadata();
    const out = await sharp(Buffer.from(splash(width, height))).png().toBuffer();
    fs.writeFileSync(file, out);
  }
  console.log('Ícones e telas de abertura gerados.');
})();
