/**
 * Aplicativo para celular (Android).
 *
 * O administrador liga ou desliga o app, envia o arquivo de instalação (.apk)
 * e escolhe quem pode baixar: todos os colaboradores ou só as pessoas marcadas
 * (users.appAccess). O APK fica guardado no próprio PostgreSQL.
 */
import crypto from 'node:crypto';
import { prisma } from './db.js';

export const MAX_APK_MB = 100;
/** O app se identifica com este trecho no "User-Agent" (capacitor.config.json). */
export const APP_USER_AGENT = 'RuvoloApp';

const summary = { id: true, enabled: true, allowAll: true, versionName: true, fileSize: true, sha256: true, uploadedAt: true, uploadedById: true };

export async function getSettings() {
  const row = await prisma.mobileApp.findUnique({ where: { id: 1 }, select: summary });
  return row || { id: 1, enabled: false, allowAll: false, versionName: null, fileSize: null, sha256: null, uploadedAt: null, uploadedById: null };
}

export function updateSettings({ enabled, allowAll }) {
  const data = {};
  if (enabled !== undefined) data.enabled = Boolean(enabled);
  if (allowAll !== undefined) data.allowAll = Boolean(allowAll);
  return prisma.mobileApp.upsert({ where: { id: 1 }, create: { id: 1, ...data }, update: data, select: summary });
}

/** Confere se o arquivo é um APK (ZIP com AndroidManifest.xml). */
export function looksLikeApk(buffer) {
  if (!buffer || buffer.length < 1024 || buffer.readUInt32LE(0) !== 0x04034b50) return false;
  return buffer.includes(Buffer.from('AndroidManifest.xml'));
}

export function saveApk({ buffer, versionName, uploadedById }) {
  const data = {
    apk: buffer,
    fileSize: buffer.length,
    sha256: crypto.createHash('sha256').update(buffer).digest('hex'),
    versionName: versionName || null,
    uploadedAt: new Date(),
    uploadedById,
  };
  return prisma.mobileApp.upsert({ where: { id: 1 }, create: { id: 1, ...data }, update: data, select: summary });
}

export async function readApk() {
  const row = await prisma.mobileApp.findUnique({ where: { id: 1 }, select: { apk: true, versionName: true } });
  return row?.apk ? row : null;
}

/** O que cada pessoa pode fazer com o app. */
export function accessFor(user, settings) {
  const allowed = Boolean(settings.enabled && user?.active && (settings.allowAll || user.appAccess));
  return {
    // Pode baixar: liberado e com um APK publicado
    available: allowed && Boolean(settings.fileSize),
    // Pode usar o chat de dentro do app
    allowedInApp: allowed,
    versionName: allowed ? settings.versionName : null,
    size: allowed ? settings.fileSize : null,
  };
}

export const isAppRequest = (req) => String(req.headers['user-agent'] || '').includes(APP_USER_AGENT);
