/**
 * Prepara o aplicativo para o endereço do servidor do chat.
 *
 * O app abre o chat publicado (não leva uma cópia das telas). Assim, toda
 * melhoria no site chega ao app na hora, e o login funciona igual ao navegador.
 *
 *   RUVOLO_SERVER_URL=https://chat.ruvolo.com.br node prepare.js
 *
 * Sem a variável, usa o servidor atual no Render.
 */
const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_URL = 'https://ruvolo-chat.onrender.com';
const server = new URL(process.env.RUVOLO_SERVER_URL || DEFAULT_URL);
// Microfone e login seguro exigem HTTPS (o navegador do Android bloqueia em HTTP)
if (server.protocol !== 'https:') {
  throw new Error('RUVOLO_SERVER_URL precisa usar HTTPS (ex.: https://chat.ruvolo.com.br).');
}
const origin = server.origin;

const config = {
  appId: 'br.com.ruvolo.chat',
  appName: 'Ruvolo',
  webDir: 'www',
  // Identifica o app para o servidor (controle de quem pode usar)
  appendUserAgent: `RuvoloApp/${require('./package.json').version}`,
  backgroundColor: '#1b7471',
  server: {
    url: origin,
    androidScheme: 'https',
    // Página mostrada se o servidor não puder ser acessado (sem internet, servidor fora do ar)
    errorPath: 'offline.html',
  },
  plugins: {
    // Com o app aberto, o próprio chat avisa (som); a notificação do sistema é para o app em segundo plano ou fechado
    PushNotifications: { presentationOptions: [] },
  },
  android: {
    allowMixedContent: false,
    captureInput: true,
  },
};
fs.writeFileSync(path.join(__dirname, 'capacitor.config.json'), JSON.stringify(config, null, 2) + '\n');

const www = path.join(__dirname, 'www');
fs.rmSync(www, { recursive: true, force: true });
fs.mkdirSync(www);
const page = (title, body) => `<!doctype html>
<html lang="pt-BR"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${title}</title>
<style>
  html, body { height: 100%; margin: 0; }
  body { display: grid; place-items: center; padding: 24px; box-sizing: border-box; background: #0f4f4d; color: #fff;
         font: 16px/1.5 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; text-align: center; }
  .logo { width: 72px; height: 72px; border-radius: 20px; background: #1b7471; display: grid; place-items: center;
          font: 700 44px Georgia, serif; margin: 0 auto 18px; box-shadow: 0 10px 30px #0005; }
  h1 { font-size: 20px; margin: 0 0 8px; } p { margin: 0 0 22px; opacity: .85; max-width: 320px; }
  button { border: 0; border-radius: 12px; padding: 14px 22px; font: 600 16px system-ui, sans-serif; background: #fff; color: #0f4f4d; }
</style></head><body><main>${body}</main></body></html>
`;
const retry = `<script>
  const SERVER = ${JSON.stringify(origin)};
  document.querySelector('button').addEventListener('click', () => location.replace(SERVER));
</script>`;
fs.writeFileSync(path.join(www, 'index.html'), page('Ruvolo', `<div class="logo">R</div><h1>Ruvolo • Conexão Interna</h1><p>Abrindo o chat…</p><button>Abrir</button>${retry}`));
fs.writeFileSync(path.join(www, 'offline.html'), page('Sem conexão', `<div class="logo">R</div><h1>Sem conexão com o chat</h1>
  <p>Verifique a internet do celular (ou a rede da empresa) e tente novamente.</p><button>Tentar novamente</button>${retry}`));

console.log(`App preparado para ${origin}`);
