import bcrypt from 'bcryptjs';
import { db, tx, nowIso } from './db.js';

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
export const getUser = (id) => db.prepare('SELECT * FROM users WHERE id = ?').get(Number(id)) || null;
export const getUserByEmail = (email) => db.prepare('SELECT * FROM users WHERE email = ?').get(String(email)) || null;
export const listUsers = () => db.prepare('SELECT * FROM users WHERE active = 1 ORDER BY name COLLATE NOCASE').all();

export function createUser({ name, email, password, passwordHash, department = '', role = 'member', status = 'available', color }) {
  const hash = passwordHash || bcrypt.hashSync(password, 10);
  const { lastInsertRowid } = db
    .prepare(`INSERT INTO users (name, email, password_hash, role, department, status, color, created_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(name, email.toLowerCase(), hash, role, department, status, color || pickColor(email), nowIso());
  return getUser(lastInsertRowid);
}

export function updateUser(id, fields) {
  const allowed = ['name', 'department', 'status', 'password_hash', 'last_seen'];
  const keys = Object.keys(fields).filter((k) => allowed.includes(k));
  if (!keys.length) return getUser(id);
  db.prepare(`UPDATE users SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...keys.map((k) => fields[k]), id);
  return getUser(id);
}

export function publicUser(u, online = false) {
  return {
    id: u.id,
    name: u.name,
    email: u.email,
    department: u.department,
    role: u.role,
    status: u.status,
    color: u.color,
    lastSeen: u.last_seen,
    online,
  };
}

/* ----------------------------------------------------------------------------
 * Associação a conversas
 * ------------------------------------------------------------------------- */
export const getMembership = (cid, uid) =>
  db.prepare('SELECT * FROM conversation_members WHERE conversation_id = ? AND user_id = ?').get(cid, uid) || null;

export const memberIds = (cid) =>
  db.prepare('SELECT user_id FROM conversation_members WHERE conversation_id = ?').all(cid).map((r) => r.user_id);

export const conversationIdsOf = (uid) =>
  db.prepare('SELECT conversation_id FROM conversation_members WHERE user_id = ?').all(uid).map((r) => r.conversation_id);

export const getConversation = (cid) => db.prepare('SELECT * FROM conversations WHERE id = ?').get(cid) || null;

const maxMessageId = (cid) => db.prepare('SELECT COALESCE(MAX(id), 0) AS m FROM messages WHERE conversation_id = ?').get(cid).m;

/* ----------------------------------------------------------------------------
 * Mensagens
 * ------------------------------------------------------------------------- */
const MSG_SELECT = `
  SELECT m.id, m.conversation_id, m.sender_id, m.type, m.body, m.attachment_id, m.created_at,
         u.name AS sender_name, u.color AS sender_color,
         a.original_name AS a_name, a.mime AS a_mime, a.size AS a_size
    FROM messages m
    LEFT JOIN users u ON u.id = m.sender_id
    LEFT JOIN attachments a ON a.id = m.attachment_id`;

function serializeMessage(r) {
  if (!r) return null;
  return {
    id: r.id,
    conversationId: r.conversation_id,
    senderId: r.sender_id,
    senderName: r.sender_name,
    senderColor: r.sender_color,
    type: r.type,
    body: r.body,
    createdAt: r.created_at,
    attachment: r.attachment_id
      ? { id: r.attachment_id, name: r.a_name, mime: r.a_mime, size: r.a_size, url: `/api/files/${r.attachment_id}` }
      : null,
  };
}

export const getMessage = (id) => serializeMessage(db.prepare(`${MSG_SELECT} WHERE m.id = ?`).get(id));

export function listMessages(cid, { before, limit = 50 } = {}) {
  const rows = before
    ? db.prepare(`${MSG_SELECT} WHERE m.conversation_id = ? AND m.id < ? ORDER BY m.id DESC LIMIT ?`).all(cid, before, limit + 1)
    : db.prepare(`${MSG_SELECT} WHERE m.conversation_id = ? ORDER BY m.id DESC LIMIT ?`).all(cid, limit + 1);
  const hasMore = rows.length > limit;
  return { messages: rows.slice(0, limit).reverse().map(serializeMessage), hasMore };
}

export function createMessage({ conversationId, senderId = null, type = 'text', body = '', attachmentId = null, createdAt = nowIso() }) {
  return tx(() => {
    const { lastInsertRowid: id } = db
      .prepare(`INSERT INTO messages (conversation_id, sender_id, type, body, attachment_id, created_at)
                VALUES (?, ?, ?, ?, ?, ?)`)
      .run(conversationId, senderId, type, body, attachmentId, createdAt);
    db.prepare('UPDATE conversations SET updated_at = ? WHERE id = ?').run(createdAt, conversationId);
    if (senderId) {
      db.prepare(`UPDATE conversation_members SET last_read_id = ?, last_delivered_id = ?
                   WHERE conversation_id = ? AND user_id = ?`).run(id, id, conversationId, senderId);
    }
    return getMessage(id);
  });
}

export const systemMessage = (conversationId, body) => createMessage({ conversationId, type: 'system', body });

/* ----------------------------------------------------------------------------
 * Anexos
 * ------------------------------------------------------------------------- */
export function createAttachment({ storedName, originalName, mime, size, uploadedBy }) {
  return db
    .prepare(`INSERT INTO attachments (stored_name, original_name, mime, size, uploaded_by, created_at)
              VALUES (?, ?, ?, ?, ?, ?)`)
    .run(storedName, originalName, mime, size, uploadedBy, nowIso()).lastInsertRowid;
}

/** Retorna o anexo somente se o usuário participa de alguma conversa onde ele foi enviado. */
export function getAttachmentForUser(attachmentId, uid) {
  return (
    db.prepare(`SELECT a.* FROM attachments a
                 WHERE a.id = ? AND EXISTS (
                   SELECT 1 FROM messages m
                     JOIN conversation_members cm ON cm.conversation_id = m.conversation_id AND cm.user_id = ?
                    WHERE m.attachment_id = a.id)`).get(attachmentId, uid) || null
  );
}

/* ----------------------------------------------------------------------------
 * Conversas
 * ------------------------------------------------------------------------- */
const SUMMARY_SQL = `
  SELECT c.id, c.type, c.name, c.description, c.color, c.created_at, c.updated_at, c.created_by,
         cm.role AS my_role, cm.muted, cm.last_read_id,
         (SELECT COUNT(*) FROM messages m
           WHERE m.conversation_id = c.id AND m.id > cm.last_read_id
             AND m.type <> 'system' AND m.sender_id IS NOT cm.user_id) AS unread,
         (SELECT COUNT(*) FROM conversation_members x WHERE x.conversation_id = c.id) AS member_count,
         (SELECT MAX(id) FROM messages m WHERE m.conversation_id = c.id) AS last_message_id,
         (SELECT x.user_id FROM conversation_members x
           WHERE x.conversation_id = c.id AND x.user_id <> cm.user_id LIMIT 1) AS peer_id,
         (SELECT MIN(x.last_read_id) FROM conversation_members x
           WHERE x.conversation_id = c.id AND x.user_id <> cm.user_id) AS others_read,
         (SELECT MIN(x.last_delivered_id) FROM conversation_members x
           WHERE x.conversation_id = c.id AND x.user_id <> cm.user_id) AS others_delivered
    FROM conversations c
    JOIN conversation_members cm ON cm.conversation_id = c.id AND cm.user_id = ?`;

function toSummary(r) {
  return {
    id: r.id,
    type: r.type,
    name: r.name,
    description: r.description,
    color: r.color,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    myRole: r.my_role,
    muted: Boolean(r.muted),
    lastReadId: r.last_read_id,
    unread: r.unread,
    memberCount: r.member_count,
    peerId: r.type === 'direct' ? r.peer_id : null,
    othersReadId: r.others_read ?? 0,
    othersDeliveredId: r.others_delivered ?? 0,
    lastMessage: r.last_message_id ? getMessage(r.last_message_id) : null,
  };
}

export const listConversations = (uid) =>
  db.prepare(`${SUMMARY_SQL} ORDER BY c.updated_at DESC`).all(uid).map(toSummary);

export function getSummary(cid, uid) {
  const row = db.prepare(`${SUMMARY_SQL} WHERE c.id = ?`).get(uid, cid);
  return row ? toSummary(row) : null;
}

export function getMembers(cid) {
  return db
    .prepare(`SELECT u.*, cm.role AS member_role, cm.last_read_id, cm.last_delivered_id
                FROM conversation_members cm JOIN users u ON u.id = cm.user_id
               WHERE cm.conversation_id = ?
               ORDER BY (cm.role = 'admin') DESC, u.name COLLATE NOCASE`)
    .all(cid);
}

export function findOrCreateDirect(a, b) {
  const key = [a, b].sort((x, y) => x - y).join(':');
  const existing = db.prepare('SELECT id FROM conversations WHERE direct_key = ?').get(key);
  if (existing) return { id: existing.id, created: false };
  return tx(() => {
    const now = nowIso();
    const { lastInsertRowid: id } = db
      .prepare(`INSERT INTO conversations (type, direct_key, created_by, created_at, updated_at) VALUES ('direct', ?, ?, ?, ?)`)
      .run(key, a, now, now);
    const add = db.prepare(`INSERT INTO conversation_members (conversation_id, user_id, role, joined_at) VALUES (?, ?, 'member', ?)`);
    add.run(id, a, now);
    add.run(id, b, now);
    return { id, created: true };
  });
}

export function createGroup({ name, description = '', creatorId, memberIds: ids, createdAt = nowIso(), color }) {
  return tx(() => {
    const { lastInsertRowid: id } = db
      .prepare(`INSERT INTO conversations (type, name, description, color, created_by, created_at, updated_at)
                VALUES ('group', ?, ?, ?, ?, ?, ?)`)
      .run(name, description, color || pickColor(name), creatorId, createdAt, createdAt);
    const add = db.prepare(`INSERT INTO conversation_members (conversation_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)`);
    add.run(id, creatorId, 'admin', createdAt);
    for (const uid of ids) if (uid !== creatorId) add.run(id, uid, 'member', createdAt);
    const creator = getUser(creatorId);
    createMessage({ conversationId: id, type: 'system', body: `${creator.name} criou o grupo "${name}"`, createdAt });
    return id;
  });
}

export function updateGroup(cid, { name, description }) {
  if (name !== undefined) db.prepare('UPDATE conversations SET name = ? WHERE id = ?').run(name, cid);
  if (description !== undefined) db.prepare('UPDATE conversations SET description = ? WHERE id = ?').run(description, cid);
}

export function addMembers(cid, uids) {
  return tx(() => {
    const max = maxMessageId(cid);
    const now = nowIso();
    const ins = db.prepare(`INSERT OR IGNORE INTO conversation_members
                              (conversation_id, user_id, role, last_read_id, last_delivered_id, joined_at)
                            VALUES (?, ?, 'member', ?, ?, ?)`);
    return uids.filter((uid) => ins.run(cid, uid, max, max, now).changes > 0);
  });
}

/** Remove um membro. Promove outro admin se necessário e apaga o grupo se ficar vazio. */
export function removeMember(cid, uid) {
  return tx(() => {
    db.prepare('DELETE FROM conversation_members WHERE conversation_id = ? AND user_id = ?').run(cid, uid);
    const remaining = memberIds(cid);
    if (!remaining.length) {
      db.prepare('DELETE FROM conversations WHERE id = ?').run(cid);
      return { deleted: true };
    }
    const hasAdmin = db.prepare(`SELECT 1 FROM conversation_members WHERE conversation_id = ? AND role = 'admin'`).get(cid);
    if (!hasAdmin) {
      db.prepare(`UPDATE conversation_members SET role = 'admin'
                   WHERE conversation_id = ? AND user_id = (
                     SELECT user_id FROM conversation_members WHERE conversation_id = ? ORDER BY joined_at LIMIT 1)`).run(cid, cid);
    }
    return { deleted: false };
  });
}

export function setMuted(cid, uid, muted) {
  db.prepare('UPDATE conversation_members SET muted = ? WHERE conversation_id = ? AND user_id = ?').run(muted ? 1 : 0, cid, uid);
}

/* ----------------------------------------------------------------------------
 * Confirmações de entrega e leitura
 * ------------------------------------------------------------------------- */
function advancePointers(cid, uid, messageId, { read }) {
  const before = getMembership(cid, uid);
  if (!before) return null;
  const target = Math.min(Number(messageId) || 0, maxMessageId(cid));
  const lastRead = read ? Math.max(before.last_read_id, target) : before.last_read_id;
  const lastDelivered = Math.max(before.last_delivered_id, target, lastRead);
  if (lastRead === before.last_read_id && lastDelivered === before.last_delivered_id) return null;
  db.prepare(`UPDATE conversation_members SET last_read_id = ?, last_delivered_id = ?
               WHERE conversation_id = ? AND user_id = ?`).run(lastRead, lastDelivered, cid, uid);
  return { conversationId: cid, userId: uid, lastReadId: lastRead, lastDeliveredId: lastDelivered };
}

export const markRead = (cid, uid, messageId) => advancePointers(cid, uid, messageId, { read: true });
export const markDelivered = (cid, uid, messageId) => advancePointers(cid, uid, messageId, { read: false });

/** Ao conectar, todas as mensagens pendentes passam a "entregues". */
export function markAllDelivered(uid) {
  const changes = [];
  for (const cid of conversationIdsOf(uid)) {
    const change = markDelivered(cid, uid, maxMessageId(cid));
    if (change) changes.push(change);
  }
  return changes;
}
