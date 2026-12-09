import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const env = process.env;
const bool = (v, def) => (v === undefined || v === '' ? def : String(v).toLowerCase() === 'true');

const dataDir = path.resolve(ROOT, env.DATA_DIR || 'data');
const uploadsDir = path.join(dataDir, 'uploads');
fs.mkdirSync(uploadsDir, { recursive: true });

function loadSecret() {
  if (env.JWT_SECRET) return env.JWT_SECRET;
  const file = path.join(dataDir, '.jwt-secret');
  if (fs.existsSync(file)) return fs.readFileSync(file, 'utf8').trim();
  const secret = crypto.randomBytes(48).toString('hex');
  fs.writeFileSync(file, secret, { mode: 0o600 });
  return secret;
}

export const config = {
  root: ROOT,
  publicDir: path.join(ROOT, 'public'),
  port: Number(env.PORT) || 3000,
  host: env.HOST || '0.0.0.0',
  dataDir,
  uploadsDir,
  jwtSecret: loadSecret(),
  sessionDays: 7,
  allowRegistration: bool(env.ALLOW_REGISTRATION, true),
  allowedDomain: (env.ALLOWED_EMAIL_DOMAIN || '').trim().toLowerCase().replace(/^@/, ''),
  maxUploadMb: Number(env.MAX_UPLOAD_MB) || 25,
  seedDemo: bool(env.SEED_DEMO, true),
  admin: {
    name: env.ADMIN_NAME || 'Administrador',
    email: (env.ADMIN_EMAIL || 'admin@ruvolo.com').toLowerCase(),
    password: env.ADMIN_PASSWORD || 'troque-esta-senha',
  },
  videoCallBaseUrl: (env.VIDEO_CALL_BASE_URL || '').trim().replace(/\/+$/, ''),
  cookieSecure: bool(env.COOKIE_SECURE, false),
  trustProxy: bool(env.TRUST_PROXY, false),
};

export function publicConfig() {
  return {
    allowRegistration: config.allowRegistration,
    allowedDomain: config.allowedDomain,
    maxUploadMb: config.maxUploadMb,
    videoCall: Boolean(config.videoCallBaseUrl),
  };
}
