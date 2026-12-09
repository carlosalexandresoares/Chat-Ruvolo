import { Server } from 'socket.io';
import { COOKIE, parseCookies, userFromToken } from './auth.js';
import * as chat from './chat.js';
import { nowIso } from './db.js';

let io = null;
const onlineCount = new Map(); // userId -> número de conexões abertas

export const isOnline = (uid) => (onlineCount.get(uid) || 0) > 0;
export const emitToUser = (uid, event, data) => io?.to(`user:${uid}`).emit(event, data);
export const emitToUsers = (uids, event, data) => {
  if (io && uids.length) io.to(uids.map((u) => `user:${u}`)).emit(event, data);
};
export const broadcast = (event, data) => io?.emit(event, data);

export function broadcastPresence(uid) {
  const u = chat.getUser(uid);
  if (u) broadcast('presence', { userId: uid, online: isOnline(uid), status: u.status, lastSeen: u.last_seen });
}

function emitReceipt(change) {
  if (change) emitToUsers(chat.memberIds(change.conversationId), 'receipt', change);
}

/** Envolve handlers de eventos para que um erro não derrube a conexão. */
const safe = (fn) => (...args) => {
  try {
    fn(...args);
  } catch (err) {
    console.error('[socket]', err);
  }
};

export function initRealtime(server) {
  io = new Server(server, { maxHttpBufferSize: 1e5, pingInterval: 20000, pingTimeout: 20000 });

  io.use((socket, next) => {
    const token = parseCookies(socket.handshake.headers.cookie)[COOKIE];
    const user = userFromToken(token);
    if (!user) return next(new Error('unauthorized'));
    socket.data.userId = user.id;
    next();
  });

  io.on('connection', (socket) => {
    const uid = socket.data.userId;
    socket.join(`user:${uid}`);

    const count = (onlineCount.get(uid) || 0) + 1;
    onlineCount.set(uid, count);
    if (count === 1) broadcastPresence(uid);

    for (const change of chat.markAllDelivered(uid)) emitReceipt(change);

    socket.on('typing', safe((payload) => {
      const cid = Number(payload?.conversationId);
      if (!chat.getMembership(cid, uid)) return;
      const others = chat.memberIds(cid).filter((id) => id !== uid);
      emitToUsers(others, 'typing', { conversationId: cid, userId: uid, isTyping: Boolean(payload?.isTyping) });
    }));

    socket.on('delivered', safe((payload) => {
      emitReceipt(chat.markDelivered(Number(payload?.conversationId), uid, Number(payload?.messageId)));
    }));

    socket.on('read', safe((payload) => {
      const cid = Number(payload?.conversationId);
      const change = chat.markRead(cid, uid, Number(payload?.messageId));
      if (!change) return;
      emitReceipt(change);
      emitToUser(uid, 'conversation:upsert', chat.getSummary(cid, uid)); // sincroniza o contador em outros dispositivos
    }));

    socket.on('disconnect', safe(() => {
      const left = (onlineCount.get(uid) || 1) - 1;
      if (left > 0) return onlineCount.set(uid, left);
      onlineCount.delete(uid);
      chat.updateUser(uid, { last_seen: nowIso() });
      broadcastPresence(uid);
    }));
  });

  return io;
}
