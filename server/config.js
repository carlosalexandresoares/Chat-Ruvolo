import 'dotenv/config';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const env = process.env;
const bool = (v, def) => (v === undefined || v === '' ? def : String(v).toLowerCase() === 'true');
const isProduction = env.NODE_ENV === 'production';

const PLACEHOLDER_SECRET = 'replace-with-a-long-random-secret';
let jwtSecret = env.JWT_SECRET && env.JWT_SECRET !== PLACEHOLDER_SECRET ? env.JWT_SECRET : '';
if (!jwtSecret) {
  if (isProduction) throw new Error('Defina JWT_SECRET nas variáveis de ambiente.');
  jwtSecret = crypto.randomBytes(48).toString('hex');
  console.warn('• JWT_SECRET não definido: usando um segredo temporário (as sessões expiram ao reiniciar).');
}

if (!env.DATABASE_URL) {
  throw new Error('Defina DATABASE_URL com a conexão do PostgreSQL (veja o .env.example).');
}

export const config = {
  root: ROOT,
  publicDir: path.join(ROOT, 'public'),
  isProduction,
  port: Number(env.PORT) || 3000,
  host: env.HOST || '0.0.0.0',
  jwtSecret,
  sessionDays: 7,
  allowRegistration: bool(env.ALLOW_REGISTRATION, true),
  allowedDomain: (env.ALLOWED_EMAIL_DOMAIN || '').trim().toLowerCase().replace(/^@/, ''),
  maxUploadMb: Math.min(Math.max(Number(env.MAX_UPLOAD_MB) || 25, 1), 100),
  seedDemo: bool(env.SEED_DEMO, !isProduction),
  admin: {
    name: env.ADMIN_NAME || 'Administrador',
    email: (env.ADMIN_EMAIL || 'admin@ruvolo.com').trim().toLowerCase(),
    password: env.ADMIN_PASSWORD || '',
  },
  cloudinary: {
    cloudName: env.CLOUDINARY_CLOUD_NAME || '',
    apiKey: env.CLOUDINARY_API_KEY || '',
    apiSecret: env.CLOUDINARY_API_SECRET || '',
  },
  videoCallBaseUrl: (env.VIDEO_CALL_BASE_URL || '').trim().replace(/\/+$/, ''),
  cookieSecure: bool(env.COOKIE_SECURE, isProduction),
  trustProxy: bool(env.TRUST_PROXY, isProduction),
};

export function publicConfig() {
  return {
    allowRegistration: config.allowRegistration,
    allowedDomain: config.allowedDomain,
    maxUploadMb: config.maxUploadMb,
    videoCall: Boolean(config.videoCallBaseUrl),
  };
}
