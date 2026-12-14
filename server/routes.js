import express from 'express';
import multer from 'multer';
import bcrypt from 'bcryptjs';
import { pipeline } from 'node:stream/promises';
import { config, publicConfig } from './config.js';
import { signToken, setSessionCookie, clearSessionCookie, requireAuth } from './auth.js';
import * as chat from './chat.js';
import { saveAttachment, openAttachment } from './storage.js';
import { emitToUser, emitToUsers, broadcast, isOnline, broadcastPresence } from './realtime.js';
import { adminRouter } from './admin.js';
import * as mobileApp from './mobileApp.js';
import * as push from './push.js';

export const api = express.Router();

/* ----------------------------------------------------------------------------
 * Utilitários
 * ------------------------------------------------------------------------- */
class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
const fail = (status, message) => {
  throw new HttpError(status, message);
};
const str = (v, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const ids = (v) => [...new Set((Array.isArray(v) ? v : []).map(Number).filter(Number.isInteger))];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const STATUSES = ['available', 'busy', 'away'];
const MAX_MESSAGE = 4000;

const toPublic = (u) => chat.publicUser(u, isOnline(u.id));

// Limite de tentativas de login por IP (janela deslizante)
// Padrão: 20 tentativas a cada 15 minutos por IP (LOGIN_RATE_LIMIT muda o número, ex.: nos testes)
const LOGIN_LIMIT = Math.max(Number(process.env.LOGIN_RATE_LIMIT) || 20, 1);
const attempts = new Map();
function authLimiter(req, res, next) {
  const now = Date.now();
  let entry = attempts.get(req.ip);
  if (!entry || entry.reset < now) {
    entry = { count: 0, reset: now + 15 * 60 * 1000 };
    attempts.set(req.ip, entry);
  }
  if (++entry.count > LOGIN_LIMIT) return res.status(429).json({ error: 'Muitas tentativas. Aguarde alguns minutos e tente novamente.' });
  next();
}
setInterval(() => {
  const now = Date.now();
  for (const [ip, entry] of attempts) if (entry.reset < now) attempts.delete(ip);
}, 10 * 60 * 1000).unref();

async function requireMember(req) {
  const cid = Number(req.params.id);
  const membership = await chat.getMembership(cid, req.user.id);
  if (!membership) fail(404, 'Conversa não encontrada.');
  return { cid, membership, conversation: await chat.getConversation(cid) };
}

async function requireGroupAdmin(req) {
  const ctx = await requireMember(req);
  if (ctx.conversation.type !== 'GROUP') fail(400, 'Ação disponível apenas para grupos.');
  if (ctx.membership.role !== 'ADMIN') fail(403, 'Apenas administradores do grupo podem fazer isso.');
  return ctx;
}

/** Envia o resumo atualizado da conversa para cada membro (contador de não lidas é individual). */
async function publishConversation(cid) {
  for (const uid of await chat.memberIds(cid)) emitToUser(uid, 'conversation:upsert', await chat.getSummary(cid, uid));
}

async function publishMessage(message, clientId = null) {
  emitToUsers(await chat.memberIds(message.conversationId), 'message:new', { message, clientId });
  // Notificação no celular (não atrasa a resposta de quem enviou)
  push.notifyNewMessage(message).catch((error) => console.error(`• Notificação no celular: ${error.message}`));
}

async function conversationDetail(cid, uid) {
  const [summary, members, pinned] = await Promise.all([chat.getSummary(cid, uid), chat.getMembers(cid), chat.listPinned(cid)]);
  return {
    ...summary,
    pinned,
    members: members.map((m) => ({
      ...toPublic(m.user),
      memberRole: m.memberRole,
      lastReadId: m.lastReadId,
      lastDeliveredId: m.lastDeliveredId,
    })),
  };
}

/* ----------------------------------------------------------------------------
 * Público
 * ------------------------------------------------------------------------- */
api.get('/config', (req, res) => res.json(publicConfig()));

api.post('/auth/login', authLimiter, async (req, res) => {
  const email = str(req.body?.email, 120).toLowerCase();
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  const user = email ? await chat.getUserByEmail(email) : null;
  if (!user || !user.active || !(await bcrypt.compare(password, user.passwordHash))) {
    fail(401, 'E-mail ou senha inválidos.');
  }
  setSessionCookie(res, signToken(user));
  res.json({ user: toPublic(user) });
});

api.post('/auth/logout', (req, res) => {
  clearSessionCookie(res);
  res.json({ ok: true });
});

/* ----------------------------------------------------------------------------
 * Autenticado
 * ------------------------------------------------------------------------- */
api.use(requireAuth);

api.get('/auth/me', (req, res) => res.json({ user: toPublic(req.user), config: publicConfig() }));

api.patch('/me', async (req, res) => {
  const fields = {};
  if (req.body?.name !== undefined) {
    fields.name = str(req.body.name, 80);
    if (fields.name.length < 2) fail(400, 'Informe seu nome completo.');
  }
  if (req.body?.department !== undefined) fields.department = str(req.body.department, 60);
  if (req.body?.extension !== undefined) {
    fields.extension = chat.normalizeExtension(req.body.extension);
    await chat.assertExtensionFree(fields.extension, req.user.id);
  }
  if (req.body?.status !== undefined) {
    if (!STATUSES.includes(req.body.status)) fail(400, 'Status inválido.');
    fields.status = req.body.status;
  }
  let user;
  try {
    user = await chat.updateUser(req.user.id, fields);
  } catch (err) {
    if (err.code === 'P2002') fail(409, 'Este ramal já pertence a outra pessoa.');
    throw err;
  }
  broadcast('user:updated', toPublic(user));
  if (fields.status) await broadcastPresence(user.id);
  res.json({ user: toPublic(user) });
});

api.post('/me/password', async (req, res) => {
  const current = typeof req.body?.current === 'string' ? req.body.current : '';
  const next = typeof req.body?.next === 'string' ? req.body.next : '';
  if (!(await bcrypt.compare(current, req.user.passwordHash))) fail(400, 'Senha atual incorreta.');
  if (next.length < 6) fail(400, 'A nova senha deve ter pelo menos 6 caracteres.');
  // Encerra as sessões de outros dispositivos e renova a deste
  const user = await chat.updateUser(req.user.id, { passwordHash: await bcrypt.hash(next, 10), endSessions: true });
  setSessionCookie(res, signToken(user));
  res.json({ ok: true });
});

/* ----- Aplicativo para celular ----- */
api.get('/app/status', async (req, res) => {
  res.set('Cache-Control', 'no-store').json({ ...mobileApp.accessFor(req.user, await mobileApp.getSettings()), push: push.pushEnabled() });
});

api.get('/app/android', async (req, res) => {
  const access = mobileApp.accessFor(req.user, await mobileApp.getSettings());
  if (!access.available) fail(403, 'O download do aplicativo não está liberado para você.');
  const apk = await mobileApp.readApk();
  if (!apk) fail(404, 'Nenhuma versão do aplicativo foi publicada.');
  const data = Buffer.from(apk.apk);
  res.set({
    'Content-Type': 'application/vnd.android.package-archive',
    'Content-Length': String(data.length),
    'Content-Disposition': 'attachment; filename="Ruvolo-Chat.apk"',
    'Cache-Control': 'no-store',
  });
  res.end(data);
});

// Quem não foi liberado não usa o chat pelo app (mesmo que tenha recebido o arquivo de alguém)
const APP_OPEN_PATHS = new Set(['/auth/me', '/auth/logout', '/app/status', '/config', '/push/token', '/push/token/remove']);
api.use(async (req, res, next) => {
  if (!mobileApp.isAppRequest(req) || APP_OPEN_PATHS.has(req.path)) return next();
  const { allowedInApp } = mobileApp.accessFor(req.user, await mobileApp.getSettings());
  if (!allowedInApp) return res.status(403).json({ error: 'O acesso pelo aplicativo não está liberado para você.', code: 'APP_BLOCKED' });
  next();
});

/* ----- Notificações no celular (aparelhos com o app) ----- */
api.post('/push/token', async (req, res) => {
  const token = str(req.body?.token, 512);
  if (token.length < 20) fail(400, 'Token de notificação inválido.');
  await push.registerToken(req.user.id, token, 'android');
  res.json({ ok: true, enabled: push.pushEnabled() });
});

api.post('/push/token/remove', async (req, res) => {
  const token = str(req.body?.token, 512);
  if (token) await push.unregisterToken(token, req.user.id);
  res.json({ ok: true });
});

api.get('/users', async (req, res) => res.json((await chat.listUsers()).map(toPublic)));

/* ----- Administração (somente administradores) ----- */
api.use('/admin', adminRouter);

/* ----- Conversas ----- */
api.get('/conversations', async (req, res) => res.json(await chat.listConversations(req.user.id)));

api.post('/conversations/direct', async (req, res) => {
  const otherId = Number(req.body?.userId);
  if (otherId === req.user.id) fail(400, 'Não é possível iniciar uma conversa com você mesmo.');
  const other = await chat.getUser(otherId);
  if (!other || !other.active) fail(404, 'Colaborador não encontrado.');
  const { id, created } = await chat.findOrCreateDirect(req.user.id, otherId);
  if (created) await publishConversation(id);
  res.json(await chat.getSummary(id, req.user.id));
});

async function activeUserIds(list, excludeId) {
  const users = await Promise.all(list.filter((id) => id !== excludeId).map((id) => chat.getUser(id)));
  return users.filter((u) => u?.active).map((u) => u.id);
}

api.post('/conversations/group', async (req, res) => {
  const name = str(req.body?.name, 80);
  const description = str(req.body?.description, 300);
  if (name.length < 2) fail(400, 'Dê um nome ao grupo.');
  const memberIds = await activeUserIds(ids(req.body?.memberIds), req.user.id);
  if (!memberIds.length) fail(400, 'Selecione pelo menos um participante.');
  const id = await chat.createGroup({ name, description, creatorId: req.user.id, memberIds });
  await publishConversation(id);
  res.status(201).json(await chat.getSummary(id, req.user.id));
});

api.get('/conversations/:id', async (req, res) => {
  const { cid } = await requireMember(req);
  res.json(await conversationDetail(cid, req.user.id));
});

api.patch('/conversations/:id', async (req, res) => {
  const { cid, conversation } = await requireGroupAdmin(req);
  const changes = {};
  if (req.body?.name !== undefined) {
    changes.name = str(req.body.name, 80);
    if (changes.name.length < 2) fail(400, 'Dê um nome ao grupo.');
  }
  if (req.body?.description !== undefined) changes.description = str(req.body.description, 300);
  await chat.updateGroup(cid, changes);
  if (changes.name && changes.name !== conversation.name) {
    await publishMessage(await chat.systemMessage(cid, `${req.user.name} alterou o nome do grupo para "${changes.name}"`));
  } else if (changes.description !== undefined && changes.description !== conversation.description) {
    await publishMessage(await chat.systemMessage(cid, `${req.user.name} alterou a descrição do grupo`));
  }
  await publishConversation(cid);
  res.json(await conversationDetail(cid, req.user.id));
});

api.patch('/conversations/:id/mute', async (req, res) => {
  const { cid } = await requireMember(req);
  await chat.setMuted(cid, req.user.id, Boolean(req.body?.muted));
  const summary = await chat.getSummary(cid, req.user.id);
  emitToUser(req.user.id, 'conversation:upsert', summary);
  res.json(summary);
});

api.post('/conversations/:id/members', async (req, res) => {
  const { cid } = await requireGroupAdmin(req);
  const userIds = await activeUserIds(ids(req.body?.userIds), null);
  if (!userIds.length) fail(400, 'Selecione pelo menos um colaborador.');
  const added = await chat.addMembers(cid, userIds);
  if (added.length) {
    const names = (await Promise.all(added.map((id) => chat.getUser(id)))).map((u) => u.name).join(', ');
    await publishMessage(await chat.systemMessage(cid, `${req.user.name} adicionou ${names}`));
    await publishConversation(cid);
  }
  res.json(await conversationDetail(cid, req.user.id));
});

api.delete('/conversations/:id/members/:userId', async (req, res) => {
  const { cid, membership, conversation } = await requireMember(req);
  const targetId = Number(req.params.userId);
  const leaving = targetId === req.user.id;
  if (conversation.type !== 'GROUP') fail(400, 'Ação disponível apenas para grupos.');
  if (!leaving && membership.role !== 'ADMIN') fail(403, 'Apenas administradores do grupo podem remover participantes.');
  if (!(await chat.getMembership(cid, targetId))) fail(404, 'Participante não encontrado.');

  const target = await chat.getUser(targetId);
  const { deleted } = await chat.removeMember(cid, targetId);
  emitToUser(targetId, 'conversation:removed', { id: cid });
  if (!deleted) {
    await publishMessage(await chat.systemMessage(cid, leaving ? `${target.name} saiu do grupo` : `${req.user.name} removeu ${target.name}`));
    await publishConversation(cid);
  }
  res.json({ ok: true });
});

/* ----- Mensagens ----- */
api.get('/conversations/:id/messages', async (req, res) => {
  const { cid } = await requireMember(req);
  const before = Number(req.query.before) || undefined;
  const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 100);
  res.json(await chat.listMessages(cid, { before, limit }));
});

api.post('/conversations/:id/messages', async (req, res) => {
  const { cid } = await requireMember(req);
  const body = typeof req.body?.body === 'string' ? req.body.body.trim() : '';
  if (!body) fail(400, 'A mensagem está vazia.');
  if (body.length > MAX_MESSAGE) fail(400, `A mensagem pode ter no máximo ${MAX_MESSAGE} caracteres.`);
  const replyToId = await chat.validReplyTarget(cid, req.body?.replyToId);
  const message = await chat.createMessage({ conversationId: cid, senderId: req.user.id, body, replyToId });
  await publishMessage(message, str(req.body?.clientId, 64) || null);
  res.status(201).json(message);
});

/* ----- Ações sobre mensagens ----- */
async function requireMessage(req, { allowDeleted = false } = {}) {
  const message = await chat.getRawMessage(Number(req.params.id));
  if (!message || !(await chat.getMembership(message.conversationId, req.user.id))) fail(404, 'Mensagem não encontrada.');
  if (message.type === 'SYSTEM') fail(400, 'Esta ação não está disponível para avisos do sistema.');
  if (message.deletedAt && !allowDeleted) fail(400, 'Esta mensagem foi apagada.');
  return message;
}

async function publishUpdate(messageId) {
  const message = await chat.getMessage(messageId);
  emitToUsers(await chat.memberIds(message.conversationId), 'message:updated', { message });
  return message;
}

async function publishPins(conversationId) {
  const pinned = await chat.listPinned(conversationId);
  emitToUsers(await chat.memberIds(conversationId), 'pins:updated', { conversationId, pinned });
  return pinned;
}

// Emoji: precisa ter um pictograma (ou bandeira) e nenhuma letra/número, até 16 caracteres
const validEmoji = (e) =>
  typeof e === 'string' && [...e].length <= 16 && /\p{Extended_Pictographic}|[\u{1F1E6}-\u{1F1FF}]/u.test(e) && !/[\p{L}\p{N}\s<>]/u.test(e);

api.put('/messages/:id/reaction', async (req, res) => {
  const message = await requireMessage(req);
  const emoji = typeof req.body?.emoji === 'string' ? req.body.emoji.trim() : '';
  if (emoji && !validEmoji(emoji)) fail(400, 'Reação inválida.');
  await chat.setReaction(message.id, req.user.id, emoji);
  res.json(await publishUpdate(message.id));
});

api.put('/messages/:id/pin', async (req, res) => {
  const message = await requireMessage(req);
  const pinned = Boolean(req.body?.pinned);
  if (pinned === Boolean(message.pinnedAt)) return res.json(await chat.listPinned(message.conversationId));
  await chat.setPinned(message, req.user.id, pinned);
  await publishMessage(await chat.systemMessage(message.conversationId, `${req.user.name} ${pinned ? 'fixou' : 'desafixou'} uma mensagem`));
  await publishUpdate(message.id);
  res.json(await publishPins(message.conversationId));
});

api.put('/messages/:id/star', async (req, res) => {
  const message = await requireMessage(req);
  const starred = Boolean(req.body?.starred);
  await chat.setStarred(message.id, req.user.id, starred);
  emitToUser(req.user.id, 'star:updated', { messageId: message.id, starred }); // sincroniza outros dispositivos
  res.json({ messageId: message.id, starred });
});

api.get('/starred', async (req, res) => res.json(await chat.listStarred(req.user.id)));

api.post('/messages/:id/forward', async (req, res) => {
  const message = await requireMessage(req);
  if (message.type === 'CALL') fail(400, 'Chamadas de vídeo não podem ser encaminhadas.');
  const targets = ids(req.body?.conversationIds).slice(0, 10);
  if (!targets.length) fail(400, 'Escolha pelo menos uma conversa.');
  for (const cid of targets) if (!(await chat.getMembership(cid, req.user.id))) fail(404, 'Conversa não encontrada.');
  const sent = [];
  for (const cid of targets) {
    const copy = await chat.createMessage({
      conversationId: cid,
      senderId: req.user.id,
      type: message.type.toLowerCase(),
      body: message.body,
      attachmentId: message.attachmentId,
      forwarded: true,
    });
    await publishMessage(copy);
    sent.push(copy);
  }
  res.status(201).json(sent);
});

api.delete('/messages/:id', async (req, res) => {
  const message = await requireMessage(req);
  if (message.senderId !== req.user.id && req.user.role !== 'ADMIN') fail(403, 'Você só pode apagar as suas próprias mensagens.');
  const wasPinned = Boolean(message.pinnedAt);
  await chat.deleteMessage(message.id);
  const updated = await publishUpdate(message.id);
  if (wasPinned) await publishPins(message.conversationId);
  res.json(updated);
});

api.post('/messages/:id/report', async (req, res) => {
  const message = await requireMessage(req);
  if (message.senderId === req.user.id) fail(400, 'Você não pode denunciar a sua própria mensagem.');
  const reason = str(req.body?.reason, 300);
  if (reason.length < 3) fail(400, 'Conte rapidamente o motivo da denúncia.');
  const sender = message.senderId ? await chat.getUser(message.senderId) : null;
  await chat.createReport({
    message,
    reporterId: req.user.id,
    reason,
    senderName: sender?.name || 'Usuário removido',
    conversationTitle: await chat.conversationTitle(message.conversationId),
  });
  const admins = (await chat.listUsers()).filter((u) => u.role === 'ADMIN' && u.active).map((u) => u.id);
  emitToUsers(admins, 'reports:new', { open: await chat.countOpenReports() });
  res.status(201).json({ ok: true });
});

/* ----- Arquivos ----- */
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: config.maxUploadMb * 1024 * 1024, files: 1 },
});

/** O multer entrega nomes não-ASCII como latin1; converte para UTF-8 quando aplicável. */
function fixFileName(name) {
  const decoded = Buffer.from(name, 'latin1').toString('utf8');
  return decoded.includes('�') ? name : decoded;
}

api.post(
  '/conversations/:id/attachments',
  async (req, res, next) => {
    await requireMember(req);
    next();
  },
  upload.single('file'),
  async (req, res) => {
    const { cid } = await requireMember(req);
    if (!req.file) fail(400, 'Nenhum arquivo enviado.');
    const mimeType = (req.file.mimetype || 'application/octet-stream').split(';')[0].trim();
    // Duração informada pelo navegador ao gravar uma mensagem de voz
    const duration = /^audio\//.test(mimeType) && req.body?.duration !== undefined
      ? Math.min(Math.max(Math.round(Number(req.body.duration) || 0), 0), 3600)
      : null;
    const attachment = await saveAttachment({
      buffer: req.file.buffer,
      name: fixFileName(req.file.originalname || 'arquivo'),
      mimeType,
      duration,
      uploadedById: req.user.id,
    });
    const message = await chat.createMessage({
      conversationId: cid,
      senderId: req.user.id,
      type: 'file',
      body: str(req.body?.caption, MAX_MESSAGE),
      attachmentId: attachment.id,
      replyToId: await chat.validReplyTarget(cid, req.body?.replyToId),
    });
    await publishMessage(message, str(req.body?.clientId, 64) || null);
    res.status(201).json(message);
  },
);

const INLINE_TYPES = /^(image\/(png|jpe?g|gif|webp|bmp)|application\/pdf|video\/(mp4|webm)|audio\/(mpeg|ogg|wav|webm|mp4|aac|x-m4a))$/;

api.get('/files/:id', async (req, res) => {
  const file = await chat.getAttachmentForUser(Number(req.params.id), req.user.id);
  if (!file) fail(404, 'Arquivo não encontrado.');
  const stream = await openAttachment(file);
  if (!stream) fail(404, 'Arquivo não encontrado no armazenamento.');
  const inlineAllowed = INLINE_TYPES.test(file.mimeType);
  const inline = inlineAllowed && !req.query.download;
  const asciiName = file.name.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, '');
  res.setHeader('Content-Type', inlineAllowed ? file.mimeType : 'application/octet-stream');
  res.setHeader('Content-Length', String(file.size));
  res.setHeader(
    'Content-Disposition',
    `${inline ? 'inline' : 'attachment'}; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(file.name)}`,
  );
  res.setHeader('Cache-Control', 'private, max-age=86400');
  await pipeline(stream, res);
});

/* ----------------------------------------------------------------------------
 * Tratamento de erros
 * ------------------------------------------------------------------------- */
export function errorHandler(err, req, res, _next) {
  if (res.headersSent) return res.destroy(err);
  if (err instanceof multer.MulterError) {
    const limit = req.originalUrl.includes('/admin/app/apk') ? mobileApp.MAX_APK_MB : config.maxUploadMb;
    const message = err.code === 'LIMIT_FILE_SIZE' ? `O arquivo excede o limite de ${limit} MB.` : 'Falha no envio do arquivo.';
    return res.status(413).json({ error: message });
  }
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Requisição inválida.' });
  const status = err.status || 500;
  if (status >= 500) console.error(err);
  res.status(status).json({ error: status >= 500 ? 'Erro interno do servidor.' : err.message });
}
