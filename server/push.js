/**
 * Notificações no celular (estilo WhatsApp), mesmo com o app fechado.
 *
 * Usa o Firebase Cloud Messaging (FCM, gratuito) pela API HTTP v1, sem bibliotecas
 * extras: o servidor assina um JWT com a conta de serviço do Firebase, troca por um
 * token de acesso do Google e envia uma notificação para cada aparelho registrado.
 *
 * Configuração: FIREBASE_SERVICE_ACCOUNT com o conteúdo do arquivo JSON da conta
 * de serviço (o JSON puro ou em base64). Sem ela, as notificações ficam desligadas
 * e o resto do chat funciona normalmente.
 */
import crypto from 'node:crypto';
import { prisma } from './db.js';
import * as mobileApp from './mobileApp.js';

const FCM_BASE = process.env.FCM_API_BASE || 'https://fcm.googleapis.com';
const SCOPE = 'https://www.googleapis.com/auth/firebase.messaging';
export const CHANNEL_ID = 'mensagens';

function loadServiceAccount() {
  const raw = (process.env.FIREBASE_SERVICE_ACCOUNT || '').trim();
  if (!raw) return null;
  try {
    const json = raw.startsWith('{') ? raw : Buffer.from(raw, 'base64').toString('utf8');
    const sa = JSON.parse(json);
    if (!sa.project_id || !sa.client_email || !sa.private_key) throw new Error('campos ausentes');
    return { projectId: sa.project_id, email: sa.client_email, key: sa.private_key, tokenUri: sa.token_uri || 'https://oauth2.googleapis.com/token' };
  } catch (error) {
    console.error(`• FIREBASE_SERVICE_ACCOUNT inválida (${error.message}): notificações no celular desligadas.`);
    return null;
  }
}

const account = loadServiceAccount();
if (account) console.log(`• Notificações no celular ativas (Firebase: ${account.projectId}).`);

export const pushEnabled = () => Boolean(account);

/* ----------------------------------------------------------------------------
 * Token de acesso do Google (válido por 1 hora; renovado antes de expirar)
 * ------------------------------------------------------------------------- */
let cached = null;
const b64url = (v) => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64url');

async function accessToken() {
  if (cached && cached.expires > Date.now() + 60_000) return cached.token;
  const now = Math.floor(Date.now() / 1000);
  const unsigned = `${b64url({ alg: 'RS256', typ: 'JWT' })}.${b64url({ iss: account.email, scope: SCOPE, aud: account.tokenUri, iat: now, exp: now + 3600 })}`;
  const signature = crypto.sign('RSA-SHA256', Buffer.from(unsigned), account.key).toString('base64url');
  const res = await fetch(account.tokenUri, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${unsigned}.${signature}` }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) throw new Error(`Google OAuth ${res.status}: ${data.error_description || data.error || 'sem token'}`);
  cached = { token: data.access_token, expires: Date.now() + (Number(data.expires_in) || 3600) * 1000 };
  return cached.token;
}

/* ----------------------------------------------------------------------------
 * Aparelhos
 * ------------------------------------------------------------------------- */
export function registerToken(userId, token, platform = 'android') {
  return prisma.pushToken.upsert({
    where: { token },
    create: { userId, token, platform },
    update: { userId, platform },
  });
}

export function unregisterToken(token, userId = null) {
  return prisma.pushToken.deleteMany({ where: { token, ...(userId ? { userId } : {}) } });
}

/* ----------------------------------------------------------------------------
 * Envio
 * ------------------------------------------------------------------------- */
function preview(message) {
  const a = message.attachment;
  if (message.deleted) return '🚫 Mensagem apagada';
  if (a && /^audio\//.test(a.mime || '')) return '🎤 Mensagem de voz';
  if (a && /^image\//.test(a.mime || '')) return message.body ? `📷 ${message.body}` : '📷 Foto';
  if (a && /^video\//.test(a.mime || '')) return message.body ? `🎥 ${message.body}` : '🎥 Vídeo';
  if (a) return `📄 ${a.name || 'Arquivo'}`;
  return message.body || '';
}

const clip = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

async function send(token, payload) {
  const res = await fetch(`${FCM_BASE}/v1/projects/${account.projectId}/messages:send`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${await accessToken()}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ message: { token, ...payload } }),
  });
  if (res.ok) return;
  const data = await res.json().catch(() => ({}));
  const code = data?.error?.details?.find?.((d) => d.errorCode)?.errorCode || data?.error?.status || '';
  // Aparelho desinstalou o app ou o token expirou: não tenta mais
  if (res.status === 404 || code === 'UNREGISTERED' || (res.status === 400 && /registration token/i.test(data?.error?.message || ''))) {
    await unregisterToken(token);
    return;
  }
  if (res.status === 401) cached = null;
  throw new Error(`FCM ${res.status} ${code}`);
}

/**
 * Notifica os participantes da conversa sobre uma nova mensagem.
 * Não notifica: quem enviou, quem silenciou a conversa, contas desativadas e quem
 * não tem mais permissão para usar o app. Uma notificação por conversa (as novas
 * substituem a anterior, com o número de mensagens não lidas), como no WhatsApp.
 */
export async function notifyNewMessage(message) {
  if (!account || !message || message.type === 'system' || !message.senderId) return;
  const members = await prisma.conversationMember.findMany({
    where: { conversationId: message.conversationId, userId: { not: message.senderId }, muted: false },
    select: {
      lastReadId: true,
      user: { select: { id: true, active: true, appAccess: true, pushTokens: { select: { token: true } } } },
      conversation: { select: { type: true, name: true } },
    },
  });
  const targets = members.filter((m) => m.user.active && m.user.pushTokens.length);
  if (!targets.length) return;

  const settings = await mobileApp.getSettings();
  const conv = targets[0].conversation;
  const isGroup = conv.type === 'GROUP';
  const text = clip(preview(message), 300);
  const title = isGroup ? conv.name : message.senderName;
  const body = isGroup ? `${message.senderName}: ${text}` : text;

  await Promise.all(
    targets.map(async (m) => {
      if (!mobileApp.accessFor(m.user, settings).allowedInApp) return;
      const unread = await prisma.message.count({
        where: { conversationId: message.conversationId, id: { gt: m.lastReadId || 0 }, senderId: { not: m.user.id }, type: { not: 'SYSTEM' }, deletedAt: null },
      });
      const payload = {
        notification: { title, body: unread > 1 ? `${body}\n(${unread} mensagens novas)` : body },
        data: { conversationId: String(message.conversationId), messageId: String(message.id) },
        android: {
          priority: 'HIGH',
          ttl: '86400s',
          collapse_key: `conv-${message.conversationId}`,
          notification: {
            channel_id: CHANNEL_ID,
            tag: `conv-${message.conversationId}`,
            icon: 'ic_stat_ruvolo',
            color: '#1B7471',
            sound: 'default',
            default_vibrate_timings: true,
            notification_priority: 'PRIORITY_HIGH',
            visibility: 'PRIVATE',
            notification_count: unread || 1,
          },
        },
      };
      await Promise.all(
        m.user.pushTokens.map((t) => send(t.token, payload).catch((error) => console.error(`• Falha ao enviar notificação: ${error.message}`))),
      );
    }),
  );
}
