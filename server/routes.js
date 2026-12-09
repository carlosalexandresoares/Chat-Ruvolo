import express from 'express';
import multer from 'multer';
import bcrypt from 'bcryptjs';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config, publicConfig } from './config.js';
import { signToken, setSessionCookie, clearSessionCookie, requireAuth } from './auth.js';
import * as chat from './chat.js';
import { emitToUser, emitToUsers, broadcast, isOnline, broadcastPresence } from './realtime.js';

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
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const STATUSES = ['available', 'busy', 'away'];
const MAX_MESSAGE = 4000;

const toPublic = (u) => chat.publicUser(u, isOnline(u.id));

// Limite simples de tentativas de login/cadastro por IP
const attempts = new Map();
function authLimiter(req, res, next) {
  const now = Date.now();
  let entry = attempts.get(req.ip);
  if (!entry || entry.reset < now) {
    entry = { count: 0, reset: now + 15 * 60 * 1000 };
    attempts.set(req.ip, entry);
  }
  if (++entry.count > 20) return res.status(429).json({ error: 'Muitas tentativas. Aguarde alguns minutos e tente novamente.' });
  next();
}

function requireMember(req) {
  const cid = Number(req.params.id);
  const membership = Number.isInteger(cid) ? chat.getMembership(cid, req.user.id) : null;
  if (!membership) fail(404, 'Conversa não encontrada.');
  return { cid, membership, conversation: chat.getConversation(cid) };
}

function requireGroupAdmin(req) {
  const ctx = requireMember(req);
  if (ctx.conversation.type !== 'group') fail(400, 'Ação disponível apenas para grupos.');
  if (ctx.membership.role !== 'admin') fail(403, 'Apenas administradores do grupo podem fazer isso.');
  return ctx;
}

/** Envia o resumo atualizado da conversa para cada membro (contador de não lidas é individual). */
function publishConversation(cid) {
  for (const uid of chat.memberIds(cid)) emitToUser(uid, 'conversation:upsert', chat.getSummary(cid, uid));
}

function publishMessage(message, clientId = null) {
  emitToUsers(chat.memberIds(message.conversationId), 'message:new', { message, clientId });
}

function conversationDetail(cid, uid) {
  return {
    ...chat.getSummary(cid, uid),
    members: chat.getMembers(cid).map((m) => ({
      ...toPublic(m),
      memberRole: m.member_role,
      lastReadId: m.last_read_id,
      lastDeliveredId: m.last_delivered_id,
    })),
  };
}

/* ----------------------------------------------------------------------------
 * Público
 * ------------------------------------------------------------------------- */
api.get('/config', (req, res) => res.json(publicConfig()));

api.post('/auth/login', authLimiter, (req, res) => {
  const email = str(req.body?.email, 120).toLowerCase();
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  const user = email ? chat.getUserByEmail(email) : null;
  if (!user || !user.active || !bcrypt.compareSync(password, user.password_hash)) {
    fail(401, 'E-mail ou senha inválidos.');
  }
  setSessionCookie(res, signToken(user));
  res.json({ user: toPublic(user) });
});

api.post('/auth/register', authLimiter, (req, res) => {
  if (!config.allowRegistration) fail(403, 'O cadastro está desativado. Fale com o administrador do sistema.');
  const name = str(req.body?.name, 80);
  const email = str(req.body?.email, 120).toLowerCase();
  const department = str(req.body?.department, 60);
  const password = typeof req.body?.password === 'string' ? req.body.password : '';

  if (name.length < 2) fail(400, 'Informe seu nome completo.');
  if (!EMAIL_RE.test(email)) fail(400, 'Informe um e-mail válido.');
  if (config.allowedDomain && !email.endsWith(`@${config.allowedDomain}`)) {
    fail(400, `Use seu e-mail corporativo (@${config.allowedDomain}).`);
  }
  if (password.length < 6) fail(400, 'A senha deve ter pelo menos 6 caracteres.');
  if (chat.getUserByEmail(email)) fail(409, 'Já existe uma conta com este e-mail.');

  const user = chat.createUser({ name, email, password, department });
  setSessionCookie(res, signToken(user));
  broadcast('user:updated', toPublic(user));
  res.status(201).json({ user: toPublic(user) });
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

api.patch('/me', (req, res) => {
  const fields = {};
  if (req.body?.name !== undefined) {
    fields.name = str(req.body.name, 80);
    if (fields.name.length < 2) fail(400, 'Informe seu nome completo.');
  }
  if (req.body?.department !== undefined) fields.department = str(req.body.department, 60);
  if (req.body?.status !== undefined) {
    if (!STATUSES.includes(req.body.status)) fail(400, 'Status inválido.');
    fields.status = req.body.status;
  }
  const user = chat.updateUser(req.user.id, fields);
  broadcast('user:updated', toPublic(user));
  if (fields.status) broadcastPresence(user.id);
  res.json({ user: toPublic(user) });
});

api.post('/me/password', (req, res) => {
  const current = typeof req.body?.current === 'string' ? req.body.current : '';
  const next = typeof req.body?.next === 'string' ? req.body.next : '';
  if (!bcrypt.compareSync(current, req.user.password_hash)) fail(400, 'Senha atual incorreta.');
  if (next.length < 6) fail(400, 'A nova senha deve ter pelo menos 6 caracteres.');
  chat.updateUser(req.user.id, { password_hash: bcrypt.hashSync(next, 10) });
  res.json({ ok: true });
});

api.get('/users', (req, res) => res.json(chat.listUsers().map(toPublic)));

/* ----- Conversas ----- */
api.get('/conversations', (req, res) => res.json(chat.listConversations(req.user.id)));

api.post('/conversations/direct', (req, res) => {
  const otherId = Number(req.body?.userId);
  if (otherId === req.user.id) fail(400, 'Não é possível iniciar uma conversa com você mesmo.');
  const other = chat.getUser(otherId);
  if (!other || !other.active) fail(404, 'Colaborador não encontrado.');
  const { id, created } = chat.findOrCreateDirect(req.user.id, otherId);
  if (created) publishConversation(id);
  res.json(chat.getSummary(id, req.user.id));
});

api.post('/conversations/group', (req, res) => {
  const name = str(req.body?.name, 80);
  const description = str(req.body?.description, 300);
  if (name.length < 2) fail(400, 'Dê um nome ao grupo.');
  const ids = [...new Set((Array.isArray(req.body?.memberIds) ? req.body.memberIds : []).map(Number))].filter(
    (id) => id !== req.user.id && chat.getUser(id)?.active,
  );
  if (!ids.length) fail(400, 'Selecione pelo menos um participante.');
  const id = chat.createGroup({ name, description, creatorId: req.user.id, memberIds: ids });
  publishConversation(id);
  res.status(201).json(chat.getSummary(id, req.user.id));
});

api.get('/conversations/:id', (req, res) => {
  const { cid } = requireMember(req);
  res.json(conversationDetail(cid, req.user.id));
});

api.patch('/conversations/:id', (req, res) => {
  const { cid, conversation } = requireGroupAdmin(req);
  const changes = {};
  if (req.body?.name !== undefined) {
    changes.name = str(req.body.name, 80);
    if (changes.name.length < 2) fail(400, 'Dê um nome ao grupo.');
  }
  if (req.body?.description !== undefined) changes.description = str(req.body.description, 300);
  chat.updateGroup(cid, changes);
  if (changes.name && changes.name !== conversation.name) {
    publishMessage(chat.systemMessage(cid, `${req.user.name} alterou o nome do grupo para "${changes.name}"`));
  } else if (changes.description !== undefined && changes.description !== conversation.description) {
    publishMessage(chat.systemMessage(cid, `${req.user.name} alterou a descrição do grupo`));
  }
  publishConversation(cid);
  res.json(conversationDetail(cid, req.user.id));
});

api.patch('/conversations/:id/mute', (req, res) => {
  const { cid } = requireMember(req);
  chat.setMuted(cid, req.user.id, Boolean(req.body?.muted));
  const summary = chat.getSummary(cid, req.user.id);
  emitToUser(req.user.id, 'conversation:upsert', summary);
  res.json(summary);
});

api.post('/conversations/:id/members', (req, res) => {
  const { cid } = requireGroupAdmin(req);
  const ids = [...new Set((Array.isArray(req.body?.userIds) ? req.body.userIds : []).map(Number))].filter(
    (id) => chat.getUser(id)?.active,
  );
  if (!ids.length) fail(400, 'Selecione pelo menos um colaborador.');
  const added = chat.addMembers(cid, ids);
  if (added.length) {
    const names = added.map((id) => chat.getUser(id).name).join(', ');
    publishMessage(chat.systemMessage(cid, `${req.user.name} adicionou ${names}`));
    publishConversation(cid);
  }
  res.json(conversationDetail(cid, req.user.id));
});

api.delete('/conversations/:id/members/:userId', (req, res) => {
  const { cid, membership, conversation } = requireMember(req);
  const targetId = Number(req.params.userId);
  const leaving = targetId === req.user.id;
  if (conversation.type !== 'group') fail(400, 'Ação disponível apenas para grupos.');
  if (!leaving && membership.role !== 'admin') fail(403, 'Apenas administradores do grupo podem remover participantes.');
  if (!chat.getMembership(cid, targetId)) fail(404, 'Participante não encontrado.');

  const target = chat.getUser(targetId);
  const { deleted } = chat.removeMember(cid, targetId);
  emitToUser(targetId, 'conversation:removed', { id: cid });
  if (!deleted) {
    publishMessage(chat.systemMessage(cid, leaving ? `${target.name} saiu do grupo` : `${req.user.name} removeu ${target.name}`));
    publishConversation(cid);
  }
  res.json({ ok: true });
});

/* ----- Mensagens ----- */
api.get('/conversations/:id/messages', (req, res) => {
  const { cid } = requireMember(req);
  const before = Number(req.query.before) || undefined;
  const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 100);
  res.json(chat.listMessages(cid, { before, limit }));
});

api.post('/conversations/:id/messages', (req, res) => {
  const { cid } = requireMember(req);
  const body = typeof req.body?.body === 'string' ? req.body.body.trim() : '';
  if (!body) fail(400, 'A mensagem está vazia.');
  if (body.length > MAX_MESSAGE) fail(400, `A mensagem pode ter no máximo ${MAX_MESSAGE} caracteres.`);
  const message = chat.createMessage({ conversationId: cid, senderId: req.user.id, body });
  publishMessage(message, str(req.body?.clientId, 64) || null);
  res.status(201).json(message);
});

/* ----- Arquivos ----- */
const upload = multer({
  storage: multer.diskStorage({
    destination: config.uploadsDir,
    filename: (req, file, cb) => {
      const ext = path.extname(file.originalname).toLowerCase().replace(/[^.a-z0-9]/g, '').slice(0, 10);
      cb(null, crypto.randomBytes(16).toString('hex') + ext);
    },
  }),
  limits: { fileSize: config.maxUploadMb * 1024 * 1024, files: 1 },
});

/** O multer entrega nomes não-ASCII como latin1; converte para UTF-8 quando aplicável. */
function fixFileName(name) {
  const decoded = Buffer.from(name, 'latin1').toString('utf8');
  return decoded.includes('�') ? name : decoded;
}

api.post(
  '/conversations/:id/attachments',
  (req, res, next) => {
    requireMember(req);
    next();
  },
  upload.single('file'),
  (req, res) => {
    const { cid } = requireMember(req);
    if (!req.file) fail(400, 'Nenhum arquivo enviado.');
    const caption = str(req.body?.caption, MAX_MESSAGE);
    const attachmentId = chat.createAttachment({
      storedName: req.file.filename,
      originalName: fixFileName(req.file.originalname).slice(0, 200),
      mime: req.file.mimetype || 'application/octet-stream',
      size: req.file.size,
      uploadedBy: req.user.id,
    });
    const message = chat.createMessage({ conversationId: cid, senderId: req.user.id, type: 'file', body: caption, attachmentId });
    publishMessage(message, str(req.body?.clientId, 64) || null);
    res.status(201).json(message);
  },
);

const INLINE_TYPES = /^(image\/(png|jpe?g|gif|webp|bmp)|application\/pdf|video\/(mp4|webm)|audio\/(mpeg|ogg|wav|webm))$/;

api.get('/files/:id', (req, res) => {
  const file = chat.getAttachmentForUser(Number(req.params.id), req.user.id);
  if (!file) fail(404, 'Arquivo não encontrado.');
  const inline = INLINE_TYPES.test(file.mime) && !req.query.download;
  const asciiName = file.original_name.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, '');
  res.setHeader('Content-Type', INLINE_TYPES.test(file.mime) ? file.mime : 'application/octet-stream');
  res.setHeader(
    'Content-Disposition',
    `${inline ? 'inline' : 'attachment'}; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(file.original_name)}`,
  );
  res.setHeader('Cache-Control', 'private, max-age=86400');
  const full = path.join(config.uploadsDir, file.stored_name);
  if (!fs.existsSync(full)) fail(404, 'Arquivo não encontrado no servidor.');
  res.sendFile(full);
});

/* ----- Chamada de vídeo ----- */
api.post('/conversations/:id/call', (req, res) => {
  const { cid } = requireMember(req);
  if (!config.videoCallBaseUrl) fail(400, 'Chamadas de vídeo ainda não foram configuradas pelo administrador.');
  const room = `ruvolo-${cid}-${crypto.randomBytes(5).toString('hex')}`;
  const message = chat.createMessage({ conversationId: cid, senderId: req.user.id, type: 'call', body: `${config.videoCallBaseUrl}/${room}` });
  publishMessage(message);
  res.status(201).json(message);
});

/* ----------------------------------------------------------------------------
 * Tratamento de erros
 * ------------------------------------------------------------------------- */
export function errorHandler(err, req, res, _next) {
  if (req.file?.path) fs.unlink(req.file.path, () => {});
  if (err instanceof multer.MulterError) {
    const message = err.code === 'LIMIT_FILE_SIZE' ? `O arquivo excede o limite de ${config.maxUploadMb} MB.` : 'Falha no envio do arquivo.';
    return res.status(413).json({ error: message });
  }
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Requisição inválida.' });
  const status = err.status || 500;
  if (status >= 500) console.error(err);
  res.status(status).json({ error: status >= 500 ? 'Erro interno do servidor.' : err.message });
}
