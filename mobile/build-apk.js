/**
 * Gera o APK assinado do app Android.
 *
 *   node build-apk.js                                    (servidor atual no Render)
 *   RUVOLO_SERVER_URL=https://chat.ruvolo.com.br node build-apk.js
 *
 * Requisitos: JDK 21 (JAVA_HOME) e Android SDK com API 36 (ANDROID_HOME).
 * O APK fica em mobile/dist/. Depois, publique-o no Painel do administrador > Aplicativo.
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const here = __dirname;
const win = process.platform === 'win32';
const env = { ...process.env };

// Android SDK
env.ANDROID_HOME ||= env.ANDROID_SDK_ROOT || (env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Android', 'Sdk'));
if (!env.ANDROID_HOME || !fs.existsSync(env.ANDROID_HOME)) throw new Error('Android SDK não encontrado. Defina ANDROID_HOME.');
// JDK 21
if (!env.JAVA_HOME) throw new Error('Defina JAVA_HOME apontando para um JDK 21.');
// Compila fora do OneDrive (evita sincronizar centenas de MB de arquivos temporários)
env.RUVOLO_BUILD_DIR ||= path.join(env.LOCALAPPDATA || require('node:os').tmpdir(), 'ruvolo-android-build');

const run = (cmd, args, cwd = here) => execFileSync(cmd, args, { cwd, env, stdio: 'inherit', shell: win });

// Notificações (Firebase): google-services.json fica junto da chave, fora do repositório
const keyDir = path.join(require('node:os').homedir(), '.ruvolo-android');
const googleServices = env.RUVOLO_GOOGLE_SERVICES || path.join(keyDir, 'google-services.json');
const gsTarget = path.join(here, 'android', 'app', 'google-services.json');
if (fs.existsSync(googleServices)) {
  const gs = JSON.parse(fs.readFileSync(googleServices, 'utf8'));
  const ids = (gs.client || []).map((c) => c.client_info?.android_client_info?.package_name);
  if (!ids.includes('br.com.ruvolo.chat')) throw new Error('google-services.json não é do app br.com.ruvolo.chat.');
  fs.copyFileSync(googleServices, gsTarget);
} else if (env.RUVOLO_NO_PUSH === 'true') {
  fs.rmSync(gsTarget, { force: true });
  console.warn('Sem google-services.json: o app será gerado SEM notificações.');
} else {
  throw new Error(`Coloque o google-services.json do Firebase em ${googleServices} (ou use RUVOLO_NO_PUSH=true).`);
}

run('node', ['prepare.js']);
run('npx', ['cap', 'sync', 'android']);
// O Gradle do Android não aceita acentos no caminho ("Área de Trabalho"): compila a partir de uma cópia
const staging = path.join(path.dirname(env.RUVOLO_BUILD_DIR), 'ruvolo-android-src');
if (/[^\x00-\x7f]/.test(staging)) throw new Error('Defina RUVOLO_BUILD_DIR numa pasta sem acentos.');
fs.rmSync(staging, { recursive: true, force: true });
const skip = new Set(['dist', 'build', '.gradle']);
fs.cpSync(here, staging, { recursive: true, filter: (src) => !skip.has(path.basename(src)) });
const androidDir = path.join(staging, 'android');
run(win ? `"${path.join(androidDir, 'gradlew.bat')}"` : './gradlew', ['assembleRelease', '--no-daemon', '-q'], androidDir);

const gradle = fs.readFileSync(path.join(here, 'android/app/build.gradle'), 'utf8');
const version = /versionName "([^"]+)"/.exec(gradle)[1];
const built = path.join(env.RUVOLO_BUILD_DIR, 'app', 'outputs', 'apk', 'release');
const apk = fs.readdirSync(built).find((f) => f.endsWith('.apk'));
if (!apk) throw new Error('APK não encontrado após a compilação.');
if (apk.includes('unsigned')) throw new Error('O APK saiu sem assinatura: confira o arquivo keystore.properties.');

fs.mkdirSync(path.join(here, 'dist'), { recursive: true });
const out = path.join(here, 'dist', `Ruvolo-Chat-${version}.apk`);
fs.copyFileSync(path.join(built, apk), out);
const data = fs.readFileSync(out);
console.log(`\nAPK pronto: ${out}`);
console.log(`Versão ${version} • ${(data.length / 1024 / 1024).toFixed(1)} MB • SHA-256 ${crypto.createHash('sha256').update(data).digest('hex')}`);
