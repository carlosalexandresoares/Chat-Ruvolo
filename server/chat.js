import bcrypt from 'bcryptjs';
import prismaPkg from '@prisma/client';
import { prisma } from './db.js';

const { Prisma } = prismaPkg;
const lower = (v) => (v ? String(v).toLowerCase() : v);
const iso = (d) => (d ? new Date(d).toISOString() : null);

/* ----------------------------------------------------------------------------
 * Cores de avatar (combinam com a paleta do design)
 * ------------------------------------------------------------------------- */
const COLORS = ['#2f6779', '#c3866a', '#6b8a64', '#7b6f99', '#a8735a', '#5d7a72', '#3a5f73', '#8f6a8a', '#4f7d6b', '#9a6a4f'];
export function pickColor(seed = '') {
  let h = 0;
  for (const ch of String(seed)) h = (h * 31 + ch.codePointAt(0)) >>> 0;
  return COLORS[h % COLORS.length];
}

/* ----------------------------------------------------------------------------
 * Usuários
 * ------------------------------------------------------------------------- */
export const getUser = (id) => (Number.isInteger(Number(id)) ? prisma.user.findUnique({ where: { id: Number(id) } }) : null);
export const getUserByEmail = (email) => prisma.user.findUnique({ where: { email: String(email).trim().toLowerCase() } });
/** Todos os usuários (inclusive desativados, para manter nomes no histórico). */
export const listUsers = () => prisma.user.findMany({ orderBy: { name: 'asc' } });
export const countUsers = () => prisma.user.count();

export async function createUser({ name, email, password, passwordHash, department = '', extension = null, role = 'member', status = 'available', color }, db = prisma) {
  return db.user.create({
    data: {
      name,
      email: email.trim().toLowerCase(),
      passwordHash: passwordHash || (await bcrypt.hash(password, 10)),
      role: role.toUpperCase(),
      department,
      extension: extension || null,
      status: status.toUpperCase(),
      color: color || pickColor(email),
    },
  });
}

export function updateUser(id, fields) {
  const data = {};
  if (fields.name !== undefined) data.name = fields.name;
  if (fields.email !== undefined) data.email = fields.email.trim().toLowerCase();
  if (fields.department !== undefined) data.department = fields.department;
  if (fields.extension !== undefined) data.extension = fields.extension || null;
  if (fields.role !== undefined) data.role = fields.role.toUpperCase();
  if (fields.active !== undefined) data.active = fields.active;
  if (fields.status !== undefined) data.status = fields.status.toUpperCase();
  if (fields.passwordHash !== undefined) data.passwordHash = fields.passwordHash;
  if (fields.lastSeen !== undefined) data.lastSeen = fields.lastSeen;
  if (fields.endSessions) data.sessionVersion = { increment: 1 };
  return prisma.user.update({ where: { id }, data });
}

/**
 * Ramal: só números (até 10 dígitos). Vazio remove o ramal.
 * Retorna null para "sem ramal" e lança erro 400 se for inválido.
 */
export function normalizeExtension(value) {
  const ext = String(value ?? '').replace(/[\s.\-()]/g, '');
  if (!ext) return null;
  if (!/^\d{1,10}$/.test(ext)) throw Object.assign(new Error('O ramal deve ter apenas números (até 10 dígitos).'), { status: 400 });
  return ext;
}

/** Garante que o ramal não pertence a outra pessoa. */
export async function assertExtensionFree(extension, exceptUserId = null) {
  if (!extension) return;
  const owner = await prisma.user.findUnique({ where: { extension }, select: { id: true, name: true } });
  if (owner && owner.id !== exceptUserId) {
    throw Object.assign(new Error(`O ramal ${extension} já pertence a ${owner.name}.`), { status: 409 });
  }
}

export const setAppAccess = (id, allowed) => prisma.user.update({ where: { id }, data: { appAccess: allowed } });

export function publicUser(u, online = false) {
  return {
    id: u.id,
    name: u.name,
    email: u.email,
    department: u.department,
    extension: u.extension || '',
    role: lower(u.role),
    status: lower(u.status),
    color: u.color,
    lastSeen: iso(u.lastSeen),
    active: u.active,
    online,
  };
}

/* ----------------------------------------------------------------------------
 * Associação a conversas
 * ------------------------------------------------------------------------- */
export const getMembership = (conversationId, userId) =>
  Number.isInteger(conversationId) && Number.isInteger(userId)
    ? prisma.conversationMember.findUnique({ where: { conversationId_userId: { conversationId, userId } } })
    : null;

export async function memberIds(conversationId) {
  const rows = await prisma.conversationMember.findMany({ where: { conversationId }, select: { userId: true } });
  return rows.map((r) => r.userId);
}

export async function conversationIdsOf(userId) {
  const rows = await prisma.conversationMember.findMany({ where: { userId }, select: { conversationId: true } });
  return rows.map((r) => r.conversationId);
}

export const getConversation = (id) => prisma.conversation.findUnique({ where: { id } });

/* ----------------------------------------------------------------------------
 * Mensagens
 * ------------------------------------------------------------------------- */
const messageInclude = {
  sender: { select: { name: true, color: true } },
  attachment: { select: { id: true, name: true, mimeType: true, size: true, duration: true } },
  replyTo: {
    select: {
      id: true,
      type: true,
      body: true,
      senderId: true,
      sender: { select: { name: true, color: true } },
      attachment: { select: { name: true, mimeType: true } },
      deletedAt: true,
    },
  },
  reactions: { select: { emoji: true, userId: true }, orderBy: { createdAt: 'asc' } },
};

function serializeReply(r) {
  if (!r) return null;
  return {
    id: r.id,
    type: lower(r.type),
    deleted: Boolean(r.deletedAt),
    body: r.deletedAt ? '' : r.body.slice(0, 300),
    senderId: r.senderId,
    senderName: r.sender?.name ?? null,
    senderColor: r.sender?.color ?? null,
    attachment: r.attachment && !r.deletedAt ? { name: r.attachment.name, mime: r.attachment.mimeType } : null,
  };
}

/** Agrupa as reações por emoji: [{ emoji, userIds }] na ordem em que apareceram. */
function groupReactions(list = []) {
  const map = new Map();
  for (const r of list) {
    if (!map.has(r.emoji)) map.set(r.emoji, []);
    map.get(r.emoji).push(r.userId);
  }
  return [...map].map(([emoji, userIds]) => ({ emoji, userIds }));
}

function serializeMessage(m) {
  if (!m) return null;
  return {
    id: m.id,
    conversationId: m.conversationId,
    senderId: m.senderId,
    senderName: m.sender?.name ?? (m.type === 'SYSTEM' ? null : 'Usuário removido'),
    senderColor: m.sender?.color ?? null,
    type: lower(m.type),
    body: m.body,
    createdAt: iso(m.createdAt),
    attachment: m.attachment
      ? { id: m.attachment.id, name: m.attachment.name, mime: m.attachment.mimeType, size: m.attachment.size, duration: m.attachment.duration ?? null, url: `/api/files/${m.attachment.id}` }
      : null,
    replyToId: m.replyToId ?? null,
    replyTo: serializeReply(m.replyTo),
    forwarded: m.forwarded,
    pinnedAt: iso(m.pinnedAt),
    deleted: Boolean(m.deletedAt),
    reactions: groupReactions(m.reactions),
  };
}

export async function getMessage(id, db = prisma) {
  return serializeMessage(await db.message.findUnique({ where: { id }, include: messageInclude }));
}

export async function listMessages(conversationId, { before, limit = 50 } = {}) {
  const rows = await prisma.message.findMany({
    where: { conversationId, ...(before ? { id: { lt: before } } : {}) },
    include: messageInclude,
    orderBy: { id: 'desc' },
    take: limit + 1,
  });
  const hasMore = rows.length > limit;
  return { messages: rows.slice(0, limit).reverse().map(serializeMessage), hasMore };
}

export async function createMessage({ conversationId, senderId = null, type = 'text', body = '', attachmentId = null, replyToId = null, forwarded = false, createdAt = new Date() }, db = null) {
  const run = async (tx) => {
    const message = await tx.message.create({
      data: { conversationId, senderId, type: type.toUpperCase(), body, attachmentId, replyToId, forwarded, createdAt },
      include: messageInclude,
    });
    await tx.conversation.update({ where: { id: conversationId }, data: { updatedAt: createdAt } });
    if (senderId) {
      await tx.conversationMember.updateMany({
        where: { conversationId, userId: senderId },
        data: { lastReadId: message.id, lastDeliveredId: message.id },
      });
    }
    return serializeMessage(message);
  };
  return db ? run(db) : prisma.$transaction(run);
}

/** Valida que a mensagem respondida existe na mesma conversa (e não é de sistema). */
export async function validReplyTarget(conversationId, replyToId) {
  const id = Number(replyToId);
  if (!Number.isInteger(id) || id <= 0) return null;
  const target = await prisma.message.findFirst({ where: { id, conversationId, type: { not: 'SYSTEM' } }, select: { id: true } });
  return target?.id ?? null;
}

/* ----------------------------------------------------------------------------
 * Ações sobre mensagens (reagir, fixar, favoritar, apagar, denunciar)
 * ------------------------------------------------------------------------- */
export const getRawMessage = (id) => (Number.isInteger(id) ? prisma.message.findUnique({ where: { id } }) : null);

/** Define (ou remove, com emoji vazio) a reação do usuário. */
export async function setReaction(messageId, userId, emoji) {
  if (emoji) {
    await prisma.messageReaction.upsert({
      where: { messageId_userId: { messageId, userId } },
      create: { messageId, userId, emoji },
      update: { emoji, createdAt: new Date() },
    });
  } else {
    await prisma.messageReaction.deleteMany({ where: { messageId, userId } });
  }
  return getMessage(messageId);
}

export const MAX_PINS = 3;

export async function listPinned(conversationId) {
  const rows = await prisma.message.findMany({
    where: { conversationId, pinnedAt: { not: null }, deletedAt: null },
    include: messageInclude,
    orderBy: { pinnedAt: 'desc' },
  });
  return rows.map(serializeMessage);
}

/** Fixa/desafixa. Ao passar do limite, desafixa a mais antiga (como no WhatsApp). */
export async function setPinned(message, userId, pinned) {
  await prisma.$transaction(async (tx) => {
    await tx.message.update({ where: { id: message.id }, data: pinned ? { pinnedAt: new Date(), pinnedById: userId } : { pinnedAt: null, pinnedById: null } });
    if (!pinned) return;
    const pins = await tx.message.findMany({ where: { conversationId: message.conversationId, pinnedAt: { not: null } }, orderBy: { pinnedAt: 'desc' }, select: { id: true } });
    const extra = pins.slice(MAX_PINS).map((p) => p.id);
    if (extra.length) await tx.message.updateMany({ where: { id: { in: extra } }, data: { pinnedAt: null, pinnedById: null } });
  });
}

export async function setStarred(messageId, userId, starred) {
  if (starred) {
    await prisma.starredMessage.upsert({ where: { userId_messageId: { userId, messageId } }, create: { userId, messageId }, update: {} });
  } else {
    await prisma.starredMessage.deleteMany({ where: { userId, messageId } });
  }
}

/** Favoritas do usuário (somente das conversas de que ainda participa). */
export async function listStarred(userId) {
  const rows = await prisma.starredMessage.findMany({
    where: { userId, message: { deletedAt: null, conversation: { members: { some: { userId } } } } },
    include: { message: { include: messageInclude } },
    orderBy: { createdAt: 'desc' },
    take: 300,
  });
  return rows.map((r) => ({ ...serializeMessage(r.message), starredAt: iso(r.createdAt) }));
}

/** "Apagar para todos": remove conteúdo, anexo, reações e fixação; mantém o aviso. */
export async function deleteMessage(messageId) {
  await prisma.$transaction([
    prisma.messageReaction.deleteMany({ where: { messageId } }),
    prisma.message.update({ where: { id: messageId }, data: { deletedAt: new Date(), body: '', attachmentId: null, pinnedAt: null, pinnedById: null } }),
  ]);
  return getMessage(messageId);
}

export async function createReport({ message, reporterId, reason, senderName, conversationTitle }) {
  const snapshot = message.attachmentId
    ? `[arquivo: ${(await prisma.attachment.findUnique({ where: { id: message.attachmentId }, select: { name: true } }))?.name || 'anexo'}] ${message.body}`.trim()
    : message.body;
  return prisma.messageReport.create({
    data: { messageId: message.id, reporterId, reason, snapshot, senderName: senderName.slice(0, 80), conversation: conversationTitle.slice(0, 120) },
  });
}

export async function listReports() {
  const rows = await prisma.messageReport.findMany({
    include: { reporter: { select: { name: true, email: true } }, message: { select: { id: true, deletedAt: true, conversationId: true } } },
    orderBy: [{ resolvedAt: { sort: 'desc', nulls: 'first' } }, { createdAt: 'desc' }],
    take: 200,
  });
  return rows.map((r) => ({
    id: r.id,
    messageId: r.messageId,
    messageDeleted: !r.message || Boolean(r.message.deletedAt),
    reporter: r.reporter?.name || 'Usuário removido',
    reporterEmail: r.reporter?.email || '',
    reason: r.reason,
    snapshot: r.snapshot,
    senderName: r.senderName,
    conversation: r.conversation,
    createdAt: iso(r.createdAt),
    resolvedAt: iso(r.resolvedAt),
    resolution: r.resolution,
  }));
}

export const countOpenReports = () => prisma.messageReport.count({ where: { resolvedAt: null } });

export function resolveReport(id, adminId, resolution) {
  return prisma.messageReport.update({ where: { id }, data: { resolvedAt: new Date(), resolvedById: adminId, resolution } });
}

/** Nome legível de uma conversa do ponto de vista de um usuário. */
export async function conversationTitle(conversationId) {
  const c = await prisma.conversation.findUnique({
    where: { id: conversationId },
    include: { members: { include: { user: { select: { id: true, name: true } } } } },
  });
  if (!c) return 'Conversa';
  if (c.type === 'GROUP') return `Grupo "${c.name}"`;
  return `Conversa entre ${c.members.map((m) => m.user.name).join(' e ')}`;
}

export const systemMessage = (conversationId, body, db) => createMessage({ conversationId, type: 'system', body }, db);

/* ----------------------------------------------------------------------------
 * Anexos
 * ------------------------------------------------------------------------- */
/** Retorna o anexo somente se o usuário participa de alguma conversa onde ele foi enviado. */
export function getAttachmentForUser(attachmentId, userId) {
  if (!Number.isInteger(attachmentId)) return null;
  return prisma.attachment.findFirst({
    where: { id: attachmentId, messages: { some: { conversation: { members: { some: { userId } } } } } },
  });
}

/* ----------------------------------------------------------------------------
 * Conversas
 * ------------------------------------------------------------------------- */
async function querySummaries(userId, conversationId = null) {
  const filter = conversationId ? Prisma.sql`AND c.id = ${conversationId}` : Prisma.empty;
  const rows = await prisma.$queryRaw`
    SELECT c.id, c.type::text AS type, c.name, c.description, c.color, c."createdAt", c."updatedAt",
           cm.role::text AS "myRole", cm.muted, cm."lastReadId",
           (SELECT COUNT(*)::int FROM messages m
             WHERE m."conversationId" = c.id AND m.id > cm."lastReadId"
               AND m.type <> 'SYSTEM' AND m."senderId" IS DISTINCT FROM cm."userId") AS unread,
           (SELECT COUNT(*)::int FROM conversation_members x WHERE x."conversationId" = c.id) AS "memberCount",
           (SELECT MAX(m.id) FROM messages m WHERE m."conversationId" = c.id) AS "lastMessageId",
           (SELECT x."userId" FROM conversation_members x
             WHERE x."conversationId" = c.id AND x."userId" <> cm."userId" LIMIT 1) AS "peerId",
           (SELECT MIN(x."lastReadId") FROM conversation_members x
             WHERE x."conversationId" = c.id AND x."userId" <> cm."userId") AS "othersRead",
           (SELECT MIN(x."lastDeliveredId") FROM conversation_members x
             WHERE x."conversationId" = c.id AND x."userId" <> cm."userId") AS "othersDelivered"
      FROM conversations c
      JOIN conversation_members cm ON cm."conversationId" = c.id AND cm."userId" = ${userId}
     WHERE TRUE ${filter}
     ORDER BY c."updatedAt" DESC`;

  const lastIds = rows.map((r) => r.lastMessageId).filter(Boolean);
  const lastMessages = lastIds.length
    ? await prisma.message.findMany({ where: { id: { in: lastIds } }, include: messageInclude })
    : [];
  const byId = new Map(lastMessages.map((m) => [m.id, serializeMessage(m)]));

  return rows.map((r) => ({
    id: r.id,
    type: lower(r.type),
    name: r.name,
    description: r.description,
    color: r.color,
    createdAt: iso(r.createdAt),
    updatedAt: iso(r.updatedAt),
    myRole: lower(r.myRole),
    muted: r.muted,
    lastReadId: r.lastReadId,
    unread: r.unread,
    memberCount: r.memberCount,
    peerId: r.type === 'DIRECT' ? r.peerId : null,
    othersReadId: r.othersRead ?? 0,
    othersDeliveredId: r.othersDelivered ?? 0,
    lastMessage: r.lastMessageId ? byId.get(r.lastMessageId) ?? null : null,
  }));
}

export const listConversations = (userId) => querySummaries(userId);
export async function getSummary(conversationId, userId) {
  const [summary] = await querySummaries(userId, conversationId);
  return summary ?? null;
}

export async function getMembers(conversationId) {
  const rows = await prisma.conversationMember.findMany({ where: { conversationId }, include: { user: true } });
  return rows
    .map((m) => ({ user: m.user, memberRole: lower(m.role), lastReadId: m.lastReadId, lastDeliveredId: m.lastDeliveredId }))
    .sort((a, b) => (a.memberRole === 'admin' ? 0 : 1) - (b.memberRole === 'admin' ? 0 : 1) || a.user.name.localeCompare(b.user.name, 'pt-BR'));
}

export async function findOrCreateDirect(a, b) {
  const directKey = [a, b].sort((x, y) => x - y).join(':');
  const existing = await prisma.conversation.findUnique({ where: { directKey }, select: { id: true } });
  if (existing) return { id: existing.id, created: false };
  try {
    const created = await prisma.conversation.create({
      data: { type: 'DIRECT', directKey, createdById: a, members: { create: [{ userId: a }, { userId: b }] } },
      select: { id: true },
    });
    return { id: created.id, created: true };
  } catch (err) {
    if (err.code !== 'P2002') throw err; // criada ao mesmo tempo por outra requisição
    const again = await prisma.conversation.findUnique({ where: { directKey }, select: { id: true } });
    return { id: again.id, created: false };
  }
}

export async function createGroup({ name, description = '', creatorId, memberIds: ids, createdAt = new Date(), color }, db = null) {
  const run = async (tx) => {
    const creator = await tx.user.findUnique({ where: { id: creatorId } });
    const conversation = await tx.conversation.create({
      data: {
        type: 'GROUP',
        name,
        description,
        color: color || pickColor(name),
        createdById: creatorId,
        createdAt,
        updatedAt: createdAt,
        members: {
          create: [
            { userId: creatorId, role: 'ADMIN', joinedAt: createdAt },
            ...ids.filter((id) => id !== creatorId).map((userId) => ({ userId, joinedAt: createdAt })),
          ],
        },
      },
    });
    await createMessage({ conversationId: conversation.id, type: 'system', body: `${creator.name} criou o grupo "${name}"`, createdAt }, tx);
    return conversation.id;
  };
  return db ? run(db) : prisma.$transaction(run);
}

export function updateGroup(conversationId, { name, description }) {
  const data = {};
  if (name !== undefined) data.name = name;
  if (description !== undefined) data.description = description;
  return prisma.conversation.update({ where: { id: conversationId }, data });
}

async function maxMessageId(conversationId, db = prisma) {
  const { _max } = await db.message.aggregate({ where: { conversationId }, _max: { id: true } });
  return _max.id ?? 0;
}

/** Adiciona participantes e retorna os IDs efetivamente incluídos. */
export function addMembers(conversationId, userIds) {
  return prisma.$transaction(async (tx) => {
    const current = new Set((await tx.conversationMember.findMany({ where: { conversationId }, select: { userId: true } })).map((r) => r.userId));
    const toAdd = userIds.filter((id) => !current.has(id));
    if (!toAdd.length) return [];
    const max = await maxMessageId(conversationId, tx);
    await tx.conversationMember.createMany({
      data: toAdd.map((userId) => ({ conversationId, userId, lastReadId: max, lastDeliveredId: max })),
      skipDuplicates: true,
    });
    return toAdd;
  });
}

/** Remove um membro. Promove outro admin se necessário e apaga o grupo se ficar vazio. */
export function removeMember(conversationId, userId) {
  return prisma.$transaction(async (tx) => {
    await tx.conversationMember.delete({ where: { conversationId_userId: { conversationId, userId } } });
    const remaining = await tx.conversationMember.findMany({ where: { conversationId }, orderBy: { joinedAt: 'asc' } });
    if (!remaining.length) {
      await tx.conversation.delete({ where: { id: conversationId } });
      return { deleted: true };
    }
    if (!remaining.some((m) => m.role === 'ADMIN')) {
      await tx.conversationMember.update({
        where: { conversationId_userId: { conversationId, userId: remaining[0].userId } },
        data: { role: 'ADMIN' },
      });
    }
    return { deleted: false };
  });
}

export function setMuted(conversationId, userId, muted) {
  return prisma.conversationMember.update({ where: { conversationId_userId: { conversationId, userId } }, data: { muted } });
}

/* ----------------------------------------------------------------------------
 * Confirmações de entrega e leitura (atualização atômica)
 * ------------------------------------------------------------------------- */
async function advancePointers(conversationId, userId, messageId, read) {
  if (!Number.isInteger(conversationId) || !Number.isInteger(userId)) return null;
  const target = Math.max(0, Math.trunc(Number(messageId) || 0));
  const rows = await prisma.$queryRaw`
    WITH cap AS (
      SELECT LEAST(${target}::int, COALESCE((SELECT MAX(id) FROM messages WHERE "conversationId" = ${conversationId}), 0)) AS v
    ), before AS (
      SELECT "lastReadId", "lastDeliveredId" FROM conversation_members
       WHERE "conversationId" = ${conversationId} AND "userId" = ${userId}
    )
    UPDATE conversation_members cm
       SET "lastReadId" = CASE WHEN ${read} THEN GREATEST(cm."lastReadId", cap.v) ELSE cm."lastReadId" END,
           "lastDeliveredId" = GREATEST(cm."lastDeliveredId", cap.v,
                               CASE WHEN ${read} THEN GREATEST(cm."lastReadId", cap.v) ELSE cm."lastReadId" END)
      FROM cap, before
     WHERE cm."conversationId" = ${conversationId} AND cm."userId" = ${userId}
    RETURNING cm."lastReadId", cm."lastDeliveredId", before."lastReadId" AS "prevRead", before."lastDeliveredId" AS "prevDelivered"`;
  const row = rows[0];
  if (!row || (row.lastReadId === row.prevRead && row.lastDeliveredId === row.prevDelivered)) return null;
  return { conversationId, userId, lastReadId: row.lastReadId, lastDeliveredId: row.lastDeliveredId };
}

export const markRead = (cid, uid, messageId) => advancePointers(cid, uid, messageId, true);
export const markDelivered = (cid, uid, messageId) => advancePointers(cid, uid, messageId, false);

/** Ao conectar, todas as mensagens pendentes passam a "entregues". */
export async function markAllDelivered(userId) {
  const rows = await prisma.$queryRaw`
    UPDATE conversation_members cm
       SET "lastDeliveredId" = sub.max_id
      FROM (SELECT "conversationId", MAX(id) AS max_id FROM messages GROUP BY "conversationId") sub
     WHERE cm."userId" = ${userId} AND sub."conversationId" = cm."conversationId" AND cm."lastDeliveredId" < sub.max_id
    RETURNING cm."conversationId", cm."lastReadId", cm."lastDeliveredId"`;
  return rows.map((r) => ({ conversationId: r.conversationId, userId, lastReadId: r.lastReadId, lastDeliveredId: r.lastDeliveredId }));
}

export const ping = () => prisma.$queryRaw`SELECT 1`;

/* ----------------------------------------------------------------------------
 * Administração
 * ------------------------------------------------------------------------- */
/** Usuários com estatísticas de uso para o painel do administrador. */
export async function listUsersForAdmin() {
  const [users, sent, convs] = await Promise.all([
    prisma.user.findMany({ orderBy: { name: 'asc' } }),
    prisma.message.groupBy({ by: ['senderId'], _count: { _all: true }, _max: { createdAt: true }, where: { senderId: { not: null } } }),
    prisma.conversationMember.groupBy({ by: ['userId'], _count: { _all: true } }),
  ]);
  const sentBy = new Map(sent.map((r) => [r.senderId, r]));
  const convsBy = new Map(convs.map((r) => [r.userId, r._count._all]));
  return users.map((u) => ({
    user: u,
    createdAt: iso(u.createdAt),
    messageCount: sentBy.get(u.id)?._count._all ?? 0,
    lastMessageAt: iso(sentBy.get(u.id)?._max.createdAt),
    conversationCount: convsBy.get(u.id) ?? 0,
  }));
}

export const countActiveAdmins = (excludeId) =>
  prisma.user.count({ where: { role: 'ADMIN', active: true, ...(excludeId ? { id: { not: excludeId } } : {}) } });

/** Conversas de um usuário, com nomes legíveis (para escolher o que exportar). */
export async function conversationsForExport(userId) {
  const rows = await prisma.conversation.findMany({
    where: { members: { some: { userId } } },
    include: {
      members: { include: { user: { select: { id: true, name: true } } } },
      _count: { select: { messages: true } },
    },
    orderBy: { updatedAt: 'desc' },
  });
  return rows.map((c) => {
    const others = c.members.filter((m) => m.userId !== userId).map((m) => m.user.name);
    return {
      id: c.id,
      type: lower(c.type),
      title: c.type === 'GROUP' ? c.name : `Conversa com ${others[0] || 'usuário removido'}`,
      participants: c.members.map((m) => m.user.name),
      messageCount: c._count.messages,
      updatedAt: iso(c.updatedAt),
    };
  });
}

/** Mensagens das conversas escolhidas, em ordem cronológica, para exportação. */
export function messagesForExport(conversationIds, { from, to } = {}) {
  const createdAt = {};
  if (from) createdAt.gte = from;
  if (to) createdAt.lte = to;
  return prisma.message.findMany({
    where: { conversationId: { in: conversationIds }, ...(from || to ? { createdAt } : {}) },
    include: messageInclude,
    orderBy: [{ conversationId: 'asc' }, { id: 'asc' }],
  });
}

/** Exclui definitivamente um usuário, saindo antes dos grupos (para promover outro admin ou apagar grupos vazios). */
export async function deleteUser(userId) {
  const groups = await prisma.conversationMember.findMany({
    where: { userId, conversation: { type: 'GROUP' } },
    select: { conversationId: true },
  });
  const affected = [];
  for (const { conversationId } of groups) {
    const { deleted } = await removeMember(conversationId, userId);
    if (!deleted) affected.push(conversationId);
  }
  await prisma.user.delete({ where: { id: userId } });
  return affected;
}
