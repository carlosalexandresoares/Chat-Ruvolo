import express from 'express';
import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import { config } from './config.js';
import * as chat from './chat.js';
import multer from 'multer';
import { broadcast, disconnectUser, isOnline, emitToUser, emitToUsers } from './realtime.js';
import * as mobileApp from './mobileApp.js';

/**
 * Painel do administrador: gestão de contas e exportação de conversas.
 * Montado em /api/admin, depois de requireAuth.
 */
export const adminRouter = express.Router();

const fail = (status, message) => {
  throw Object.assign(new Error(message), { status });
};
const str = (v, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ROLES = ['admin', 'member'];
const MIN_PASSWORD = 6;

const generatePassword = () => crypto.randomBytes(6).toString('base64url').replace(/[-_]/g, 'x') + Math.floor(10 + Math.random() * 90);

adminRouter.use((req, res, next) => {
  if (req.user.role !== 'ADMIN') fail(403, 'Acesso restrito aos administradores.');
  next();
});

function adminUser(row) {
  return {
    ...chat.publicUser(row.user, isOnline(row.user.id)),
    appAccess: row.user.appAccess,
    createdAt: row.createdAt,
    messageCount: row.messageCount,
    lastMessageAt: row.lastMessageAt,
    conversationCount: row.conversationCount,
  };
}

async function findAdminUser(id) {
  const row = (await chat.listUsersForAdmin()).find((r) => r.user.id === id);
  return row ? adminUser(row) : null;
}

async function targetUser(req) {
  const user = await chat.getUser(Number(req.params.id));
  if (!user) fail(404, 'Usuário não encontrado.');
  return user;
}

function validateEmail(email) {
  if (!EMAIL_RE.test(email)) fail(400, 'Informe um e-mail válido.');
  if (config.allowedDomain && !email.endsWith(`@${config.allowedDomain}`)) {
    fail(400, `Use um e-mail corporativo (@${config.allowedDomain}).`);
  }
}

/** Avisa todos os clientes e, se a conta foi bloqueada, derruba as conexões dela. */
function publishUser(user) {
  broadcast('user:updated', chat.publicUser(user, isOnline(user.id)));
  if (!user.active) disconnectUser(user.id);
}

/* ----- Listagem ----- */
adminRouter.get('/users', async (req, res) => {
  res.json((await chat.listUsersForAdmin()).map(adminUser));
});

/* ----- Criar conta ----- */
adminRouter.post('/users', async (req, res) => {
  const name = str(req.body?.name, 80);
  const email = str(req.body?.email, 120).toLowerCase();
  const department = str(req.body?.department, 60);
  const extension = chat.normalizeExtension(req.body?.extension);
  const role = ROLES.includes(req.body?.role) ? req.body.role : 'member';
  let password = typeof req.body?.password === 'string' ? req.body.password : '';

  if (name.length < 2) fail(400, 'Informe o nome completo.');
  validateEmail(email);
  const generated = !password;
  if (generated) password = generatePassword();
  if (password.length < MIN_PASSWORD) fail(400, `A senha deve ter pelo menos ${MIN_PASSWORD} caracteres.`);
  if (await chat.getUserByEmail(email)) fail(409, 'Já existe uma conta com este e-mail.');
  await chat.assertExtensionFree(extension);

  let user;
  try {
    user = await chat.createUser({ name, email, password, department, extension, role });
  } catch (err) {
    if (err.code === 'P2002') fail(409, String(err.meta?.target).includes('extension') ? 'Este ramal já pertence a outra pessoa.' : 'Já existe uma conta com este e-mail.');
    throw err;
  }
  publishUser(user);
  console.log(`[admin] ${req.user.email} criou a conta ${email}`);
  res.status(201).json({ user: await findAdminUser(user.id), password: generated ? password : null });
});

/* ----- Editar conta ----- */
adminRouter.patch('/users/:id', async (req, res) => {
  const target = await targetUser(req);
  const isSelf = target.id === req.user.id;
  const fields = {};

  if (req.body?.name !== undefined) {
    fields.name = str(req.body.name, 80);
    if (fields.name.length < 2) fail(400, 'Informe o nome completo.');
  }
  if (req.body?.email !== undefined) {
    fields.email = str(req.body.email, 120).toLowerCase();
    validateEmail(fields.email);
    const other = await chat.getUserByEmail(fields.email);
    if (other && other.id !== target.id) fail(409, 'Já existe uma conta com este e-mail.');
  }
  if (req.body?.department !== undefined) fields.department = str(req.body.department, 60);
  if (req.body?.extension !== undefined) {
    fields.extension = chat.normalizeExtension(req.body.extension);
    await chat.assertExtensionFree(fields.extension, target.id);
  }
  if (req.body?.role !== undefined) {
    if (!ROLES.includes(req.body.role)) fail(400, 'Função inválida.');
    fields.role = req.body.role;
  }
  if (req.body?.active !== undefined) fields.active = Boolean(req.body.active);

  const losesAdmin = (fields.role === 'member' || fields.active === false) && target.role === 'ADMIN' && target.active;
  if (isSelf && losesAdmin) fail(400, 'Você não pode remover o seu próprio acesso de administrador.');
  if (losesAdmin && (await chat.countActiveAdmins(target.id)) === 0) fail(400, 'O sistema precisa de pelo menos um administrador ativo.');
  if (fields.active === false && target.active) fields.endSessions = true;

  let user;
  try {
    user = await chat.updateUser(target.id, fields);
  } catch (err) {
    if (err.code === 'P2002') fail(409, String(err.meta?.target).includes('extension') ? 'Este ramal já pertence a outra pessoa.' : 'Já existe uma conta com este e-mail.');
    throw err;
  }
  publishUser(user);
  if (fields.role && fields.role !== target.role.toLowerCase()) emitToUser(user.id, 'me:role', { role: fields.role });
  console.log(`[admin] ${req.user.email} editou a conta ${user.email}`);
  res.json(await findAdminUser(user.id));
});

/* ----- Redefinir senha ----- */
adminRouter.post('/users/:id/password', async (req, res) => {
  const target = await targetUser(req);
  let password = typeof req.body?.password === 'string' ? req.body.password : '';
  const generated = !password;
  if (generated) password = generatePassword();
  if (password.length < MIN_PASSWORD) fail(400, `A senha deve ter pelo menos ${MIN_PASSWORD} caracteres.`);
  const endSessions = target.id !== req.user.id; // não derruba a própria sessão do admin
  await chat.updateUser(target.id, { passwordHash: await bcrypt.hash(password, 10), endSessions });
  if (endSessions) disconnectUser(target.id);
  console.log(`[admin] ${req.user.email} redefiniu a senha de ${target.email}`);
  res.json({ password: generated ? password : null });
});

/* ----- Encerrar sessões abertas ----- */
adminRouter.post('/users/:id/logout', async (req, res) => {
  const target = await targetUser(req);
  if (target.id === req.user.id) fail(400, 'Use "Sair" no seu menu para encerrar a sua própria sessão.');
  await chat.updateUser(target.id, { endSessions: true });
  disconnectUser(target.id);
  res.json({ ok: true });
});

/* ----- Excluir definitivamente ----- */
adminRouter.delete('/users/:id', async (req, res) => {
  const target = await targetUser(req);
  if (target.id === req.user.id) fail(400, 'Você não pode excluir a sua própria conta.');
  if (target.role === 'ADMIN' && target.active && (await chat.countActiveAdmins(target.id)) === 0) {
    fail(400, 'O sistema precisa de pelo menos um administrador ativo.');
  }
  disconnectUser(target.id);
  await chat.deleteUser(target.id);
  broadcast('user:deleted', { id: target.id });
  console.log(`[admin] ${req.user.email} excluiu a conta ${target.email}`);
  res.json({ ok: true });
});

/* ----------------------------------------------------------------------------
 * Denúncias de mensagens
 * ------------------------------------------------------------------------- */
adminRouter.get('/reports', async (req, res) => res.json(await chat.listReports()));
adminRouter.get('/reports/count', async (req, res) => res.json({ open: await chat.countOpenReports() }));

/** action: "dismiss" (arquivar sem mudanças) ou "delete" (apagar a mensagem para todos). */
adminRouter.post('/reports/:id/resolve', async (req, res) => {
  const id = Number(req.params.id);
  const action = req.body?.action === 'delete' ? 'deleted' : 'dismissed';
  const report = (await chat.listReports()).find((r) => r.id === id);
  if (!report) fail(404, 'Denúncia não encontrada.');
  if (action === 'deleted' && report.messageId && !report.messageDeleted) {
    const message = await chat.deleteMessage(report.messageId);
    emitToUsers(await chat.memberIds(message.conversationId), 'message:updated', { message });
    const pinned = await chat.listPinned(message.conversationId);
    emitToUsers(await chat.memberIds(message.conversationId), 'pins:updated', { conversationId: message.conversationId, pinned });
  }
  await chat.resolveReport(id, req.user.id, action);
  console.log(`[admin] ${req.user.email} resolveu a denúncia #${id} (${action})`);
  res.json(await chat.listReports());
});

/* ----------------------------------------------------------------------------
 * Exportação de conversas
 * ------------------------------------------------------------------------- */
adminRouter.get('/users/:id/conversations', async (req, res) => {
  const target = await targetUser(req);
  res.json(await chat.conversationsForExport(target.id));
});

const TZ = 'America/Sao_Paulo';
const dateFmt = new Intl.DateTimeFormat('pt-BR', { timeZone: TZ, day: '2-digit', month: '2-digit', year: 'numeric' });
const timeFmt = new Intl.DateTimeFormat('pt-BR', { timeZone: TZ, hour: '2-digit', minute: '2-digit' });

function describe(m) {
  if (m.deletedAt) return '[mensagem apagada]';
  if (m.type === 'SYSTEM') return m.body;
  if (m.type === 'CALL') return `[chamada de vídeo] ${m.body}`;
  if (m.attachment) return `[arquivo: ${m.attachment.name}]${m.body ? ` ${m.body}` : ''}`;
  return m.body;
}

function replySnippet(m) {
  if (!m.replyTo) return '';
  const text = m.replyTo.attachment ? `[arquivo: ${m.replyTo.attachment.name}] ${m.replyTo.body}` : m.replyTo.body;
  return `${m.replyTo.sender?.name || 'Usuário removido'}: "${text.replace(/\s+/g, ' ').trim().slice(0, 80)}"`;
}

/** Converte "AAAA-MM-DD" para o início/fim do dia no horário de Brasília. */
function parseDay(value, endOfDay) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value || '')) return null;
  const date = new Date(`${value}T${endOfDay ? '23:59:59.999' : '00:00:00'}-03:00`);
  return Number.isNaN(date.getTime()) ? null : date;
}

function exportTxt(user, convs, byConv, range) {
  const lines = [
    `Exportação de conversas — ${user.name} <${user.email}>`,
    `Gerado em ${dateFmt.format(new Date())} às ${timeFmt.format(new Date())} (horário de Brasília)`,
  ];
  if (range) lines.push(`Período: ${range}`);
  for (const c of convs) {
    const msgs = byConv.get(c.id) || [];
    lines.push('', '='.repeat(70), `${c.title} (${c.type === 'group' ? 'grupo' : 'conversa individual'})`, `Participantes: ${c.participants.join(', ')}`, `${msgs.length} mensagem(ns)`, '='.repeat(70));
    let day = '';
    for (const m of msgs) {
      const d = dateFmt.format(m.createdAt);
      if (d !== day) {
        lines.push('', `--- ${d} ---`);
        day = d;
      }
      if (m.type === 'SYSTEM') {
        lines.push(`[${timeFmt.format(m.createdAt)}] * ${m.body}`);
        continue;
      }
      if (m.forwarded) lines.push('    ↪ encaminhada');
      if (m.replyTo) lines.push(`    ↪ em resposta a ${replySnippet(m)}`);
      lines.push(`[${timeFmt.format(m.createdAt)}] ${m.sender?.name || 'Usuário removido'}: ${describe(m)}`);
    }
  }
  return lines.join('\r\n') + '\r\n';
}

function exportCsv(convs, byConv) {
  const cell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const rows = [['Conversa', 'Tipo', 'Data', 'Hora', 'Remetente', 'Mensagem', 'Arquivo', 'Em resposta a'].map(cell).join(';')];
  for (const c of convs) {
    for (const m of byConv.get(c.id) || []) {
      rows.push(
        [
          c.title,
          c.type === 'group' ? 'Grupo' : 'Individual',
          dateFmt.format(m.createdAt),
          timeFmt.format(m.createdAt),
          m.type === 'SYSTEM' ? 'Sistema' : m.sender?.name || 'Usuário removido',
          m.deletedAt ? '[mensagem apagada]' : m.type === 'CALL' ? `[chamada de vídeo] ${m.body}` : m.body,
          m.attachment?.name || '',
          replySnippet(m),
        ]
          .map(cell)
          .join(';'),
      );
    }
  }
  return '﻿' + rows.join('\r\n') + '\r\n'; // BOM: o Excel abre os acentos corretamente
}

function exportJson(user, convs, byConv) {
  return JSON.stringify(
    {
      user: { id: user.id, name: user.name, email: user.email },
      exportedAt: new Date().toISOString(),
      conversations: convs.map((c) => ({
        ...c,
        messages: (byConv.get(c.id) || []).map((m) => ({
          id: m.id,
          createdAt: m.createdAt.toISOString(),
          type: m.type.toLowerCase(),
          sender: m.type === 'SYSTEM' ? null : m.sender?.name || 'Usuário removido',
          body: m.body,
          attachment: m.attachment?.name || null,
          replyTo: m.replyTo ? { id: m.replyTo.id, sender: m.replyTo.sender?.name || null, body: m.replyTo.body } : null,
        })),
      })),
    },
    null,
    2,
  );
}

const FORMATS = {
  txt: { type: 'text/plain; charset=utf-8', ext: 'txt' },
  csv: { type: 'text/csv; charset=utf-8', ext: 'csv' },
  json: { type: 'application/json; charset=utf-8', ext: 'json' },
};

adminRouter.get('/users/:id/export', async (req, res) => {
  const target = await targetUser(req);
  const format = FORMATS[req.query.format] ? req.query.format : 'txt';
  const all = await chat.conversationsForExport(target.id);
  const wanted = String(req.query.conversations || '')
    .split(',')
    .map(Number)
    .filter((n) => Number.isInteger(n) && n > 0);
  const convs = wanted.length ? all.filter((c) => wanted.includes(c.id)) : all;
  if (!convs.length) fail(400, 'Nenhuma conversa selecionada para exportar.');

  const from = parseDay(req.query.from, false);
  const to = parseDay(req.query.to, true);
  const messages = await chat.messagesForExport(convs.map((c) => c.id), { from, to });
  const byConv = new Map();
  for (const m of messages) {
    if (!byConv.has(m.conversationId)) byConv.set(m.conversationId, []);
    byConv.get(m.conversationId).push(m);
  }
  const range = from || to ? `${from ? dateFmt.format(from) : 'início'} a ${to ? dateFmt.format(to) : 'hoje'}` : '';

  const content =
    format === 'csv' ? exportCsv(convs, byConv) : format === 'json' ? exportJson(target, convs, byConv) : exportTxt(target, convs, byConv, range);

  const slug = target.name.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-|-$/g, '').toLowerCase() || 'usuario';
  const stamp = new Date().toISOString().slice(0, 10);
  const fileName = `conversas-${slug}-${stamp}.${FORMATS[format].ext}`;
  console.log(`[admin] ${req.user.email} exportou ${messages.length} mensagens de ${target.email} (${format})`);
  res.setHeader('Content-Type', FORMATS[format].type);
  res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
  res.setHeader('Cache-Control', 'no-store');
  res.send(content);
});

/* ----------------------------------------------------------------------------
 * Aplicativo para celular
 * ------------------------------------------------------------------------- */
const appSummary = (s) => ({
  enabled: s.enabled,
  allowAll: s.allowAll,
  release: s.fileSize ? { versionName: s.versionName, size: s.fileSize, sha256: s.sha256, uploadedAt: s.uploadedAt } : null,
});

adminRouter.get('/app', async (req, res) => {
  res.json(appSummary(await mobileApp.getSettings()));
});

adminRouter.put('/app', async (req, res) => {
  const settings = await mobileApp.updateSettings({ enabled: req.body?.enabled, allowAll: req.body?.allowAll });
  broadcast('app:changed', {});
  console.log(`[admin] ${req.user.email} alterou o aplicativo: liberado=${settings.enabled}, todos=${settings.allowAll}`);
  res.json(appSummary(settings));
});

adminRouter.put('/users/:id/app-access', async (req, res) => {
  const target = await targetUser(req);
  const user = await chat.setAppAccess(target.id, Boolean(req.body?.allowed));
  emitToUser(user.id, 'app:changed', {});
  res.json({ id: user.id, appAccess: user.appAccess });
});

const apkUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: mobileApp.MAX_APK_MB * 1024 * 1024, files: 1 } });

adminRouter.post('/app/apk', apkUpload.single('file'), async (req, res) => {
  if (!req.file) fail(400, 'Selecione o arquivo .apk do aplicativo.');
  if (!mobileApp.looksLikeApk(req.file.buffer)) fail(400, 'O arquivo enviado não é um aplicativo Android (.apk).');
  const versionName = str(req.body?.versionName, 40);
  const settings = await mobileApp.saveApk({ buffer: req.file.buffer, versionName, uploadedById: req.user.id });
  broadcast('app:changed', {});
  console.log(`[admin] ${req.user.email} publicou o aplicativo ${versionName || '(sem versão)'} (${req.file.size} bytes)`);
  res.status(201).json(appSummary(settings));
});
