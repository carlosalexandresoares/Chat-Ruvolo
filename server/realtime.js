import { Server } from 'socket.io';
import { COOKIE, parseCookies, userFromToken } from './auth.js';
import * as chat from './chat.js';

let io = null;
const onlineCount = new Map(); // userId -> número de conexões abertas

export const isOnline = (uid) => (onlineCount.get(uid) || 0) > 0;
export const emitToUser = (uid, event, data) => io?.to(`user:${uid}`).emit(event, data);
export const emitToUsers = (uids, event, data) => {
  if (io && uids.length) io.to(uids.map((u) => `user:${u}`)).emit(event, data);
};
export const broadcast = (event, data) => io?.emit(event, data);
/** Derruba as conexões abertas de um usuário (desativado ou com sessões encerradas). */
export const disconnectUser = (uid) => io?.in(`user:${uid}`).disconnectSockets(true);

export async function broadcastPresence(uid) {
  const u = await chat.getUser(uid);
  if (u) broadcast('presence', { userId: uid, online: isOnline(uid), status: u.status.toLowerCase(), lastSeen: u.lastSeen?.toISOString() ?? null });
}

async function emitReceipt(change) {
  if (change) emitToUsers(await chat.memberIds(change.conversationId), 'receipt', change);
}

/** Envolve handlers assíncronos para que um erro não derrube a conexão. */
const safe = (fn) => async (...args) => {
  try {
    await fn(...args);
  } catch (err) {
    console.error('[socket]', err);
  }
};

export function initRealtime(server) {
  io = new Server(server, { maxHttpBufferSize: 1e5, pingInterval: 20000, pingTimeout: 20000 });

  io.use(async (socket, next) => {
    try {
      const user = await userFromToken(parseCookies(socket.handshake.headers.cookie)[COOKIE]);
      if (!user) return next(new Error('unauthorized'));
      socket.data.userId = user.id;
      next();
    } catch (err) {
      console.error('[socket auth]', err);
      next(new Error('unavailable'));
    }
  });

  io.on('connection', async (socket) => {
    const uid = socket.data.userId;
    socket.join(`user:${uid}`);

    const count = (onlineCount.get(uid) || 0) + 1;
    onlineCount.set(uid, count);

    socket.on('typing', safe(async (payload) => {
      const cid = Number(payload?.conversationId);
      if (!(await chat.getMembership(cid, uid))) return;
      const others = (await chat.memberIds(cid)).filter((id) => id !== uid);
      emitToUsers(others, 'typing', { conversationId: cid, userId: uid, isTyping: Boolean(payload?.isTyping) });
    }));

    socket.on('delivered', safe(async (payload) => {
      await emitReceipt(await chat.markDelivered(Number(payload?.conversationId), uid, Number(payload?.messageId)));
    }));

    socket.on('read', safe(async (payload) => {
      const cid = Number(payload?.conversationId);
      const change = await chat.markRead(cid, uid, Number(payload?.messageId));
      if (!change) return;
      await emitReceipt(change);
      emitToUser(uid, 'conversation:upsert', await chat.getSummary(cid, uid)); // sincroniza outros dispositivos
    }));

    socket.on('disconnect', safe(async () => {
      const left = (onlineCount.get(uid) || 1) - 1;
      if (left > 0) return onlineCount.set(uid, left);
      onlineCount.delete(uid);
      await chat.updateUser(uid, { lastSeen: new Date() });
      await broadcastPresence(uid);
    }));

    await safe(async () => {
      if (count === 1) await broadcastPresence(uid);
      for (const change of await chat.markAllDelivered(uid)) await emitReceipt(change);
    })();
  });

  return io;
}

export const closeRealtime = () => new Promise((resolve) => (io ? io.close(() => resolve()) : resolve()));
