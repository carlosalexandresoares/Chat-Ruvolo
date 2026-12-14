import { api } from './api.js';
import { icons } from './icons.js';
import * as U from './utils.js';
import { getPrefs, setPrefs, applyPrefs, isDark, WALLPAPERS, wallpaperColor, doodleUrl } from './prefs.js';
import { openAdmin, adminRefresh, adminReportsChanged } from './admin.js';

/* ==========================================================================
 * Estado
 * ======================================================================== */
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

const STATUS = {
  available: { label: 'Disponível' },
  busy: { label: 'Ocupado' },
  away: { label: 'Ausente' },
};
const EMOJIS = '😀 😁 😂 🤣 😊 😍 😘 😎 🤔 😅 😉 🙂 🙃 😢 😭 😡 😴 🤝 👍 👎 👏 🙌 🙏 💪 👋 ✌️ 👌 👀 🎉 🎊 ✅ ❌ ⚠️ 📌 📎 📄 📊 📅 ⏰ 🚀 💡 🔥 ⭐ ❤️ 💚 ☕ 🏭 🚚 🔧 📦 📞'.split(' ');

const state = {
  me: null,
  config: {},
  users: new Map(), // id -> usuário público
  convs: new Map(), // id -> resumo da conversa
  messages: new Map(), // conversationId -> mensagens carregadas (ordem crescente)
  hasMore: new Map(),
  details: new Map(), // conversationId -> { members: Map }
  typing: new Map(), // conversationId -> Map(userId -> timeout)
  drafts: new Map(),
  activeId: null,
  filter: 'all',
  query: '',
  msgQuery: '',
  loadingMore: false,
  reply: null, // mensagem sendo respondida na conversa ativa
  starred: new Set(), // ids das mensagens favoritas
  pins: new Map(), // conversationId -> mensagens fixadas (mais recente primeiro)
  pinIndex: 0,
};

const QUICK_REACTIONS = ['👍', '❤️', '😂', '😮', '😢', '🙏'];
const MORE_REACTIONS = '👍 ❤️ 😂 😮 😢 🙏 👏 🙌 🎉 🔥 💯 ✅ 👀 🤝 💪 😍 🥰 😘 😁 🤣 😅 😉 😎 🤔 🙄 😬 😴 😡 😭 🥲 😱 🤯 🥳 👌 ✌️ 🤞 👋 🙋 💡 ⭐ 💚 💙 ☕ 🍷 🥂 🍻 🚀 ⚠️ ❌'.split(' ');

let socket = null;
let connectedOnce = false;
const typingState = { active: false, conversationId: null, timer: null };

/* ==========================================================================
 * Inicialização
 * ======================================================================== */
document.addEventListener('DOMContentLoaded', init);

async function init() {
  applyPrefs();
  $$('[data-icon]').forEach((node) => (node.innerHTML = icons[node.dataset.icon] || ''));
  renderThemeButton();
  bindAuth();
  bindApp();
  api.onUnauthorized = () => location.reload();

  try {
    const { user, config } = await api.get('/api/auth/me');
    state.config = config;
    await startApp(user);
  } catch {
    try {
      state.config = await api.get('/api/config');
    } catch {
      /* servidor indisponível: o formulário mostrará o erro */
    }
    showAuth();
  } finally {
    $('#splash').classList.add('hidden');
  }
}

/* ==========================================================================
 * Autenticação
 * ======================================================================== */
function showAuth() {
  $('#app').classList.add('hidden');
  $('#help-btn').classList.add('hidden');
  $('#auth').classList.remove('hidden');
  $('#login-form input').focus();
}

function bindAuth() {
  const handle = (formId, url) => {
    const form = $(formId);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const error = $('.form-error', form);
      const button = $('button[type=submit]', form);
      error.textContent = '';
      button.disabled = true;
      try {
        const data = Object.fromEntries(new FormData(form));
        const { user } = await api.post(url, data);
        if (!state.config.maxUploadMb) state.config = (await api.get('/api/auth/me')).config;
        form.reset();
        await startApp(user);
      } catch (err) {
        error.textContent = err.message;
      } finally {
        button.disabled = false;
      }
    });
  };
  handle('#login-form', '/api/auth/login');
}

async function startApp(user) {
  state.me = user;
  // No app do celular, confere primeiro se a pessoa foi liberada
  if (IN_APP) {
    await loadAppStatus();
    if (!state.app?.allowedInApp) {
      $('#auth').classList.add('hidden');
      return;
    }
  }
  const [users, convs] = await Promise.all([api.get('/api/users'), api.get('/api/conversations')]);
  if (!state.config.maxUploadMb) state.config = (await api.get('/api/auth/me')).config;
  setUsers(users);
  state.convs = new Map(convs.map((c) => [c.id, c]));
  loadStarred();
  if (!IN_APP) loadAppStatus();

  $('#auth').classList.add('hidden');
  $('#app').classList.remove('hidden');
  $('#help-btn').classList.remove('hidden');

  renderProfile();
  renderList();
  updateBadges();
  connectSocket();
  route();
  if (IN_APP) {
    initPush();
    checkAppUpdate();
    document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && clearPushFor(state.activeId));
  }
}

function setUsers(users) {
  state.users = new Map(users.map((u) => [u.id, u]));
  const me = state.users.get(state.me.id);
  if (me) state.me = { ...me, online: true };
}

/* ==========================================================================
 * Tempo real
 * ======================================================================== */
function connectSocket() {
  socket = window.io({ transports: ['websocket', 'polling'] });

  socket.on('connect', () => {
    $('#offline-bar').classList.add('hidden');
    if (connectedOnce) resync();
    connectedOnce = true;
  });
  socket.on('disconnect', () => $('#offline-bar').classList.remove('hidden'));
  socket.on('connect_error', (err) => {
    if (err.message === 'unauthorized') location.reload();
    else $('#offline-bar').classList.remove('hidden');
  });

  socket.on('message:new', onMessage);
  socket.on('receipt', onReceipt);
  socket.on('typing', onTyping);
  socket.on('presence', onPresence);
  socket.on('user:updated', onUserUpdated);
  socket.on('conversation:upsert', onConversationUpsert);
  socket.on('conversation:removed', onConversationRemoved);
  socket.on('user:deleted', onUserDeleted);
  socket.on('message:updated', onMessageUpdated);
  socket.on('pins:updated', onPinsUpdated);
  socket.on('app:changed', loadAppStatus);
  socket.on('star:updated', ({ messageId, starred }) => {
    if (starred) state.starred.add(messageId);
    else state.starred.delete(messageId);
    renderMessages();
  });
  socket.on('reports:new', ({ open }) => {
    adminReportsChanged(open);
    toast('Nova denúncia de mensagem recebida no painel do administrador.');
  });
}

async function loadStarred() {
  try {
    state.starred = new Set((await api.get('/api/starred')).map((m) => m.id));
    renderMessages();
  } catch {
    /* não essencial */
  }
}

/** Reação, apagar, fixar… — a mensagem chega inteira e substitui a versão local. */
function onMessageUpdated({ message: m }) {
  const list = state.messages.get(m.conversationId);
  const i = list ? list.findIndex((x) => x.id === m.id) : -1;
  if (i >= 0) {
    const prev = list[i];
    list[i] = { ...m, clientId: prev.clientId, attachment: m.attachment && prev.attachment?.localUrl ? { ...m.attachment, localUrl: prev.attachment.localUrl } : m.attachment };
  }
  if (state.reply?.id === m.id && m.deleted) cancelReply();
  const c = state.convs.get(m.conversationId);
  if (c?.lastMessage?.id === m.id) {
    c.lastMessage = m;
    renderList();
  }
  if (m.conversationId === state.activeId) renderMessages();
}

function onPinsUpdated({ conversationId, pinned }) {
  state.pins.set(conversationId, pinned);
  if (conversationId === state.activeId) {
    state.pinIndex = 0;
    renderPinned();
  }
}

/** Após reconectar, recarrega o que pode ter sido perdido. */
async function resync() {
  try {
    const [users, convs] = await Promise.all([api.get('/api/users'), api.get('/api/conversations')]);
    setUsers(users);
    state.convs = new Map(convs.map((c) => [c.id, c]));
    const id = state.activeId;
    if (id && state.convs.has(id)) {
      const pending = (state.messages.get(id) || []).filter((m) => m.pending || m.failed);
      const { messages, hasMore } = await api.get(`/api/conversations/${id}/messages`);
      state.messages.set(id, [...messages, ...pending]);
      state.hasMore.set(id, hasMore);
      await loadDetail(id);
      renderMessages({ toBottom: true });
      markRead();
    } else if (id) {
      location.hash = '';
    }
    renderProfile();
    renderList();
    renderHeader();
    updateBadges();
  } catch (err) {
    console.warn('Falha ao sincronizar', err);
  }
}

async function onMessage({ message: m, clientId }) {
  let conv = state.convs.get(m.conversationId);
  if (!conv) {
    try {
      conv = await api.get(`/api/conversations/${m.conversationId}`);
      delete conv.members;
      state.convs.set(conv.id, conv);
    } catch {
      return;
    }
    renderList();
    updateBadges();
    if (m.senderId !== state.me.id) notify(m, conv);
    return;
  }

  const mine = m.senderId === state.me.id;
  const list = state.messages.get(conv.id);
  if (list) insertMessage(list, m, clientId);
  if (!conv.lastMessage || conv.lastMessage.pending || m.id >= (conv.lastMessage.id || 0)) conv.lastMessage = m;
  conv.updatedAt = m.createdAt;
  clearTyping(conv.id, m.senderId);

  if (!mine) {
    socket.emit('delivered', { conversationId: conv.id, messageId: m.id });
    const viewing = conv.id === state.activeId && document.visibilityState === 'visible';
    if (!viewing && m.type !== 'system') conv.unread = (conv.unread || 0) + 1;
    notify(m, conv);
  }

  if (conv.id === state.activeId) {
    renderMessages({ toBottom: mine });
    markRead();
  }
  renderList();
  updateBadges();
}

function insertMessage(list, message, clientId) {
  if (clientId) {
    const i = list.findIndex((x) => x.clientId === clientId);
    if (i >= 0) {
      // Mantém o clientId (chave do elemento na tela) e a prévia local da imagem: assim a
      // mensagem confirmada não é redesenhada do zero e a imagem não pisca.
      const localUrl = list[i].attachment?.localUrl;
      list[i] = { ...message, clientId, attachment: message.attachment && localUrl ? { ...message.attachment, localUrl } : message.attachment };
      return;
    }
  }
  if (list.some((x) => x.id === message.id)) return;
  const firstPending = list.findIndex((x) => x.pending || x.failed);
  if (firstPending >= 0) list.splice(firstPending, 0, message);
  else list.push(message);
}

function onReceipt({ conversationId, userId, lastReadId, lastDeliveredId }) {
  if (userId === state.me.id) return;
  const members = state.details.get(conversationId)?.members;
  const member = members?.get(userId);
  if (member) Object.assign(member, { lastReadId, lastDeliveredId });
  const c = state.convs.get(conversationId);
  if (c) {
    if (members) {
      const others = [...members.values()].filter((m) => m.id !== state.me.id);
      c.othersReadId = Math.min(...others.map((m) => m.lastReadId));
      c.othersDeliveredId = Math.min(...others.map((m) => m.lastDeliveredId));
    } else if (c.type === 'direct') {
      Object.assign(c, { othersReadId: lastReadId, othersDeliveredId: lastDeliveredId });
    }
    renderList();
  }
  if (conversationId === state.activeId) renderMessages();
}

function onTyping({ conversationId, userId, isTyping }) {
  if (isTyping) {
    if (!state.typing.has(conversationId)) state.typing.set(conversationId, new Map());
    const map = state.typing.get(conversationId);
    clearTimeout(map.get(userId));
    map.set(userId, setTimeout(() => clearTyping(conversationId, userId), 6000));
  } else {
    return clearTyping(conversationId, userId);
  }
  renderList();
  if (conversationId === state.activeId) renderHeader();
}

function clearTyping(conversationId, userId) {
  const map = state.typing.get(conversationId);
  if (!map?.has(userId)) return;
  clearTimeout(map.get(userId));
  map.delete(userId);
  renderList();
  if (conversationId === state.activeId) renderHeader();
}

function typingNames(conversationId) {
  const map = state.typing.get(conversationId);
  if (!map?.size) return null;
  return [...map.keys()].map((id) => U.firstName(state.users.get(id)?.name || 'Alguém'));
}

function onPresence({ userId, online, status, lastSeen }) {
  const user = state.users.get(userId);
  if (!user) return;
  Object.assign(user, { online, status, lastSeen });
  if (userId === state.me.id) Object.assign(state.me, { status });
  for (const d of state.details.values()) {
    const member = d.members.get(userId);
    if (member) Object.assign(member, { online, status, lastSeen });
  }
  renderProfile();
  renderList();
  renderHeader();
  adminRefresh();
  if (!$('#info-panel').classList.contains('hidden')) renderInfo();
}

function onUserUpdated(user) {
  state.users.set(user.id, { ...state.users.get(user.id), ...user });
  if (user.id === state.me.id) state.me = { ...state.me, ...user };
  renderProfile();
  renderList();
  renderHeader();
  adminRefresh();
}

/** Conta excluída pelo administrador: mantém o nome no histórico, mas some das listas. */
function onUserDeleted({ id }) {
  const user = state.users.get(id);
  if (user) user.active = false;
  renderList();
  renderHeader();
  adminRefresh();
}

function onConversationUpsert(summary) {
  if (!summary) return;
  const prev = state.convs.get(summary.id);
  // Mantém mensagem otimista (ainda não confirmada) como prévia
  if (prev?.lastMessage?.pending && !summary.lastMessage) summary.lastMessage = prev.lastMessage;
  state.convs.set(summary.id, { ...prev, ...summary });
  if (summary.id === state.activeId) {
    loadDetail(summary.id).then(() => {
      renderHeader();
      if (!$('#info-panel').classList.contains('hidden')) renderInfo();
    });
  }
  renderList();
  renderHeader();
  updateBadges();
}

function onConversationRemoved({ id }) {
  const wasActive = state.activeId === id;
  state.convs.delete(id);
  state.messages.delete(id);
  state.details.delete(id);
  if (wasActive) {
    location.hash = '';
    toast('Você não participa mais deste grupo.');
  }
  renderList();
  updateBadges();
}

/* ==========================================================================
 * Navegação
 * ======================================================================== */
window.addEventListener('hashchange', route);

function route() {
  if (!state.me) return;
  const match = /^#\/c\/(\d+)$/.exec(location.hash);
  const id = match ? Number(match[1]) : null;
  if (id && state.convs.has(id)) openConversation(id);
  else closeConversation();
}

const navigate = (id) => {
  if (location.hash === `#/c/${id}`) route();
  else location.hash = `#/c/${id}`;
};

async function openConversation(id) {
  clearPushFor(id);
  if (state.activeId === id) return;
  saveDraft();
  stopTyping();
  cancelReply();
  state.activeId = id;
  state.msgQuery = '';
  const box = $('#messages');
  box.replaceChildren();
  delete box.dataset.conv;
  state.pinIndex = 0;
  renderPinned();
  $('#msg-search').classList.add('hidden');
  $('#msg-search-input').value = '';
  $('#info-panel').classList.add('hidden');
  $('#emoji-panel').classList.add('hidden');
  $('#chat-empty').classList.add('hidden');
  $('#chat-active').classList.remove('hidden');
  $('#app').classList.add('chat-open');

  if (rec.recorder) stopRecording(false);
  const input = $('#composer-input');
  input.value = state.drafts.get(id) || '';
  autoGrow();

  renderHeader();
  renderList();

  if (!state.messages.has(id)) {
    $('#messages').innerHTML = `<div class="loading-more">Carregando mensagens…</div>`;
    try {
      const { messages, hasMore } = await api.get(`/api/conversations/${id}/messages`);
      state.messages.set(id, messages);
      state.hasMore.set(id, hasMore);
    } catch (err) {
      toast(err.message, 'error');
      return;
    }
    if (state.activeId !== id) return;
  }
  renderMessages({ toBottom: true });
  markRead();
  if (!U.isMobile()) input.focus();

  loadDetail(id).then(() => {
    if (state.activeId !== id) return;
    renderHeader();
    renderMessages();
  });
}

function closeConversation() {
  saveDraft();
  stopTyping();
  cancelReply();
  state.activeId = null;
  $('#app').classList.remove('chat-open');
  $('#chat-active').classList.add('hidden');
  $('#info-panel').classList.add('hidden');
  $('#chat-empty').classList.remove('hidden');
  renderList();
}

function saveDraft() {
  if (!state.activeId) return;
  const value = $('#composer-input').value;
  if (value.trim()) state.drafts.set(state.activeId, value);
  else state.drafts.delete(state.activeId);
}

async function loadDetail(id) {
  try {
    const detail = await api.get(`/api/conversations/${id}`);
    const { members, pinned, ...summary } = detail;
    state.details.set(id, { members: new Map(members.map((m) => [m.id, m])) });
    state.pins.set(id, pinned || []);
    if (id === state.activeId) renderPinned();
    const prev = state.convs.get(id);
    state.convs.set(id, { ...prev, ...summary, lastMessage: prev?.lastMessage?.pending ? prev.lastMessage : summary.lastMessage });
    for (const m of members) {
      const u = state.users.get(m.id);
      if (u) Object.assign(u, { online: m.online, status: m.status, lastSeen: m.lastSeen, name: m.name });
    }
  } catch (err) {
    if (err.status === 404) onConversationRemoved({ id });
  }
}

/* ==========================================================================
 * Renderização — barra lateral
 * ======================================================================== */
function avatarHtml({ name, color, size = 54, status, online, cls = '' }) {
  const dot = online ? `<span class="dot ${status && status !== 'available' ? status : ''}"></span>` : '';
  return `<div class="avatar ${cls}" style="--av:${U.esc(color || '#1b7471')};--size:${size}px">${U.esc(U.initials(name))}${dot}</div>`;
}

const convPeer = (c) => (c.type === 'direct' ? state.users.get(c.peerId) : null);
const convTitle = (c) => (c.type === 'group' ? c.name : convPeer(c)?.name || 'Colaborador');

function convAvatar(c, size) {
  const peer = convPeer(c);
  if (peer) return avatarHtml({ name: peer.name, color: peer.color, size, online: peer.online, status: peer.status });
  return avatarHtml({ name: c.name, color: c.color, size });
}

function previewText(c) {
  const m = c.lastMessage;
  if (!m) return c.type === 'group' ? 'Grupo criado' : 'Nova conversa';
  let text;
  if (m.type === 'system') return m.body;
  if (m.deleted) return m.senderId === state.me.id ? '🚫 Você apagou esta mensagem' : '🚫 Mensagem apagada';
  if (isVoice(m.attachment)) text = `🎤 Mensagem de voz${m.attachment.duration ? ` (${fmtDur(m.attachment.duration)})` : ''}`;
  else if (m.type === 'file') text = `${m.attachment?.mime?.startsWith('image/') ? '📷' : '📎'} ${m.body || m.attachment?.name || 'Arquivo'}`;
  else text = m.body;
  if (m.senderId === state.me.id) return `Você: ${text}`;
  if (c.type === 'group') return `${U.firstName(m.senderName)}: ${text}`;
  return text;
}

function renderList() {
  if (!state.me) return;
  const q = U.norm(state.query);
  let items = [...state.convs.values()].filter((c) => c.lastMessage || c.type === 'group' || c.id === state.activeId);
  if (state.filter === 'unread') items = items.filter((c) => c.unread > 0 || c.id === state.activeId);
  if (state.filter === 'groups') items = items.filter((c) => c.type === 'group');
  if (q) items = items.filter((c) => U.norm(convTitle(c)).includes(q));
  const ts = (c) => c.lastMessage?.createdAt || c.updatedAt || '';
  items.sort((a, b) => ts(b).localeCompare(ts(a)));

  let html = items.map(convItemHtml).join('');

  // Na busca, sugere colaboradores sem conversa aberta
  if (q && state.filter !== 'groups') {
    const withChat = new Set(items.filter((c) => c.type === 'direct' && c.lastMessage).map((c) => c.peerId));
    const people = [...state.users.values()].filter(
      (u) => u.active !== false && u.id !== state.me.id && !withChat.has(u.id) && U.norm(`${u.name} ${u.department} ${u.extension || ''}`).includes(q),
    );
    if (people.length) {
      html += `<li class="list-section">COLABORADORES</li>`;
      html += people
        .map(
          (u) => `<li class="conv-item" data-user="${u.id}">
            ${avatarHtml({ name: u.name, color: u.color, online: u.online, status: u.status })}
            <div class="conv-body"><div class="conv-row"><span class="conv-name">${U.esc(u.name)}</span></div>
            <div class="conv-preview"><span>${U.esc(personSub(u))}</span></div></div></li>`,
        )
        .join('');
    }
  }

  if (!html) {
    const msg = q
      ? 'Nenhuma conversa encontrada.'
      : state.filter === 'unread'
        ? 'Tudo em dia! Nenhuma conversa não lida.'
        : state.filter === 'groups'
          ? 'Você ainda não participa de grupos.'
          : 'Nenhuma conversa ainda.<br>Clique em <strong>+ Nova</strong> para começar.';
    html = `<li class="list-empty">${msg}</li>`;
  }
  $('#conv-list').innerHTML = html;
}

function convItemHtml(c) {
  const typing = typingNames(c.id);
  const mine = c.lastMessage?.senderId === state.me.id && c.lastMessage?.type !== 'system';
  const tick = mine ? `<span class="tick ${statusOf(c.lastMessage)}">${tickIcon(statusOf(c.lastMessage))}</span>` : '';
  const preview = typing
    ? `<span class="typing-text">${U.esc(c.type === 'group' ? `${typing[0]} está digitando…` : 'digitando…')}</span>`
    : `${tick}<span>${U.esc(previewText(c))}</span>`;
  const classes = ['conv-item', c.id === state.activeId && 'active', c.unread > 0 && 'has-unread', c.muted && 'muted'].filter(Boolean).join(' ');
  return `<li class="${classes}" data-conv="${c.id}">
    ${convAvatar(c, 54)}
    <div class="conv-body">
      <div class="conv-row"><span class="conv-name">${U.esc(convTitle(c))}</span><span class="conv-time">${U.listTime(c.lastMessage?.createdAt || c.updatedAt)}</span></div>
      <div class="conv-row"><div class="conv-preview">${preview}</div>
        <div class="conv-meta">${c.muted ? icons.bellOff : ''}${c.unread > 0 ? `<span class="badge">${c.unread > 99 ? '99+' : c.unread}</span>` : ''}</div>
      </div>
    </div>
  </li>`;
}

function renderProfile() {
  const me = state.me;
  if (!me) return;
  $('#me-avatar').innerHTML = avatarHtml({ name: me.name, color: me.color, size: 58 });
  $('#me-name').textContent = me.name;
  $('#me-status').innerHTML = `<i class="status-dot ${me.status}"></i>${STATUS[me.status]?.label || 'Disponível'}`;
}

function updateBadges() {
  const total = [...state.convs.values()].reduce((sum, c) => sum + (c.muted ? 0 : c.unread || 0), 0);
  document.title = total ? `(${total}) Ruvolo • Conexão Interna` : 'Ruvolo • Conexão Interna';
  $('.bell-dot').classList.toggle('hidden', total === 0);
  setFaviconBadge(total);
}

/* Ícone da aba com a bolinha vermelha de não lidas (como no WhatsApp Web) */
const FAVICON_URL = '/img/icon.svg';
let faviconBase = null;
let faviconShown = -1;
function setFaviconBadge(count) {
  if (count === faviconShown) return;
  faviconShown = count;
  // Ícone do app instalado (PWA) também mostra o número, onde o sistema suportar
  if ('setAppBadge' in navigator) (count ? navigator.setAppBadge(count) : navigator.clearAppBadge()).catch(() => {});

  let link = document.querySelector('link[rel="icon"]');
  if (!link) {
    link = Object.assign(document.createElement('link'), { rel: 'icon' });
    document.head.append(link);
  }
  if (!count) {
    link.type = 'image/svg+xml';
    link.href = FAVICON_URL;
    return;
  }
  const draw = () => {
    if (faviconShown !== count) return; // chegou outra atualização enquanto carregava
    const size = 64;
    const canvas = Object.assign(document.createElement('canvas'), { width: size, height: size });
    const ctx = canvas.getContext('2d');
    ctx.drawImage(faviconBase, 0, 0, size, size);
    const text = count > 99 ? '99+' : String(count);
    ctx.font = `bold ${text.length > 2 ? 26 : 34}px Arial, sans-serif`;
    const h = 40;
    const w = Math.max(h, ctx.measureText(text).width + 16);
    const x = size - w;
    const y = 0;
    ctx.fillStyle = '#e5383b';
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, h / 2);
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.strokeStyle = '#fff';
    ctx.stroke();
    ctx.fillStyle = '#fff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, x + w / 2, y + h / 2 + 2);
    link.type = 'image/png';
    link.href = canvas.toDataURL('image/png');
  };
  if (faviconBase?.complete && faviconBase.naturalWidth) return draw();
  if (!faviconBase) {
    faviconBase = new Image();
    faviconBase.src = FAVICON_URL;
  }
  faviconBase.addEventListener('load', draw, { once: true });
}

/* ==========================================================================
 * Renderização — conversa
 * ======================================================================== */
function renderHeader() {
  const c = state.convs.get(state.activeId);
  if (!c) return;
  $('#chat-avatar').innerHTML = convAvatar(c, 54);
  $('#chat-name').textContent = convTitle(c);
  const sub = $('#chat-sub');
  const typing = typingNames(c.id);
  sub.classList.toggle('typing', Boolean(typing));
  if (typing) {
    sub.textContent = c.type === 'group' ? `${typing.join(', ')} ${typing.length > 1 ? 'estão' : 'está'} digitando…` : 'digitando…';
  } else if (c.type === 'group') {
    const members = state.details.get(c.id)?.members;
    sub.textContent = `${c.memberCount} participante${c.memberCount === 1 ? '' : 's'}`;
    sub.title = members ? [...members.values()].map((m) => m.name).join(', ') : '';
  } else {
    const peer = convPeer(c);
    sub.textContent = peer?.online ? `online • ${STATUS[peer.status]?.label || 'Disponível'}` : U.lastSeen(peer?.lastSeen);
    sub.title = peer?.department || '';
  }
  const peer = c.type === 'direct' ? convPeer(c) : null;
  $('#ext-btn').classList.toggle('hidden', !peer?.extension);
  $('#ext-num').innerHTML = peer?.extension ? `<span class="ext-label">Ramal </span>${U.esc(peer.extension)}` : '';
}

function statusOf(m) {
  if (!m) return 'sent';
  if (m.failed) return 'failed';
  if (m.pending) return 'pending';
  const members = state.details.get(m.conversationId)?.members;
  if (!members) {
    const c = state.convs.get(m.conversationId);
    if (c?.othersReadId >= m.id) return 'read';
    if (c?.othersDeliveredId >= m.id) return 'delivered';
    return 'sent';
  }
  const others = [...members.values()].filter((x) => x.id !== state.me.id);
  if (!others.length) return 'read';
  if (others.every((x) => x.lastReadId >= m.id)) return 'read';
  if (others.every((x) => x.lastDeliveredId >= m.id)) return 'delivered';
  return 'sent';
}

function tickIcon(status) {
  if (status === 'pending') return icons.clock;
  if (status === 'failed') return icons.alert;
  if (status === 'sent') return icons.check;
  return icons.checks;
}

function highlight(text, q) {
  if (!q) return U.linkify(text);
  const source = U.norm(text);
  const needle = U.norm(q);
  let out = '';
  let last = 0;
  let i = source.indexOf(needle);
  while (i >= 0 && needle) {
    out += U.esc(text.slice(last, i)) + `<mark class="mark">${U.esc(text.slice(i, i + needle.length))}</mark>`;
    last = i + needle.length;
    i = source.indexOf(needle, last);
  }
  return out + U.esc(text.slice(last));
}

/** Texto curto que representa uma mensagem (citações, barra de resposta). */
function snippetOf(m) {
  if (!m) return '';
  const a = m.attachment;
  if (isVoice(a)) return '🎤 Mensagem de voz';
  if (a) {
    const icon = /^image\//.test(a.mime || '') ? '📷' : '📎';
    return `${icon} ${m.body || (icon === '📷' ? 'Foto' : a.name)}`;
  }
  return m.body || '';
}

function quoteHtml(r) {
  if (r.deleted) return `<div class="quote gone" data-jump="${r.id}"><span>🚫 Mensagem apagada</span></div>`;
  const mineQuote = r.senderId === state.me.id;
  const name = mineQuote ? 'Você' : r.senderName || 'Usuário removido';
  const color = mineQuote ? 'var(--primary)' : r.senderColor || 'var(--primary)';
  return `<div class="quote" data-jump="${r.id}" style="--qc:${U.esc(color)}"><strong>${U.esc(name)}</strong><span>${U.esc(snippetOf(r))}</span></div>`;
}

/** Monta a citação a partir de uma mensagem carregada (para a mensagem otimista e a barra). */
const replyFrom = (m) => ({
  id: m.id,
  type: m.type,
  body: (m.body || '').slice(0, 300),
  senderId: m.senderId,
  senderName: m.senderName,
  senderColor: m.senderColor,
  attachment: m.attachment ? { name: m.attachment.name, mime: m.attachment.mime } : null,
});

const canReply = (m) => m && typeof m.id === 'number' && m.type !== 'system' && !m.deleted;

function messageHtml(m, { first, last, isGroup }) {
  const mine = m.senderId === state.me.id;
  const classes = ['msg', mine ? 'out' : 'in', first && 'first', last && 'last', m.failed && 'failed'].filter(Boolean).join(' ');

  const avatar =
    !mine && isGroup
      ? last
        ? avatarHtml({ name: m.senderName, color: m.senderColor, size: 32, cls: 'msg-av' })
        : '<div class="avatar msg-av spacer"></div>'
      : '';
  const sender = !mine && isGroup && first ? `<div class="msg-sender">${U.esc(m.senderName)}</div>` : '';

  let content = '';
  const a = m.attachment;
  if (a) {
    const url = a.localUrl || a.url;
    const isImage = /^image\/(png|jpe?g|gif|webp|bmp)$/.test(a.mime || '');
    if (isVoice(a) && url) {
      content = voiceHtml(m, url, mine);
    } else if (isImage && url) {
      content = `<a class="msg-img" href="${U.esc(url)}" data-view><img src="${U.esc(url)}" alt="${U.esc(a.name)}" loading="lazy"></a>`;
    } else {
      const nameHtml = a.url
        ? `<a href="${U.esc(a.url)}" target="_blank" rel="noopener"><strong>${U.esc(a.name)}</strong></a>`
        : `<strong>${U.esc(a.name)}</strong>`;
      content = `<div class="file-card"><div class="file-ic">${icons.file}</div>
        <div class="file-info">${nameHtml}<span>${U.fileExt(a.name)} • ${U.fileSize(a.size)}</span></div>
        ${a.url ? `<a class="file-dl" href="${U.esc(a.url)}?download=1" title="Baixar" aria-label="Baixar arquivo">${icons.download}</a>` : ''}</div>`;
    }
    if (m.uploading) content += `<div class="progress"><span style="width:${Math.round((m.progress || 0) * 100)}%"></span></div>`;
  }
  if (m.body) content += `<div class="msg-text">${highlight(m.body, state.msgQuery)}</div>`;
  if (m.deleted) content = `<div class="msg-deleted">${icons.ban}${mine ? 'Você apagou esta mensagem' : 'Esta mensagem foi apagada'}</div>`;

  let quote = '';
  if (m.deleted) quote = '';
  else if (m.replyTo) quote = quoteHtml(m.replyTo);
  else if (m.replyToId) quote = `<div class="quote gone"><span>Mensagem original indisponível</span></div>`;
  if (m.forwarded && !m.deleted) quote = `<div class="fwd">${icons.forward}Encaminhada</div>` + quote;

  const reactions = !m.deleted && m.reactions?.length
    ? `<div class="reactions">${m.reactions
        .map((g) => {
          const names = g.userIds.map((id) => (id === state.me.id ? 'Você' : state.users.get(id)?.name || 'Usuário')).join(', ');
          return `<button class="rx ${g.userIds.includes(state.me.id) ? 'mine' : ''}" data-react="${U.esc(g.emoji)}" title="${U.esc(names)}">${U.esc(g.emoji)}${g.userIds.length > 1 ? `<small>${g.userIds.length}</small>` : ''}</button>`;
        })
        .join('')}</div>`
    : '';
  const flags = `${m.pinnedAt && !m.deleted ? `<span class="meta-ic" title="Fixada">${icons.pin}</span>` : ''}${state.starred.has(m.id) && !m.deleted ? `<span class="meta-ic" title="Favorita">${icons.star}</span>` : ''}`;
  const menuBtn = typeof m.id === 'number' && !m.deleted ? `<button class="msg-menu-btn" data-menu title="Mais opções" aria-label="Opções da mensagem">${icons.chevronDown}</button>` : '';

  const error = m.failed ? `<span class="msg-error">Não enviada • toque para tentar de novo</span>` : '';
  // O ícone de status é preenchido depois (updateTicks), para que uma mudança de
  // "entregue" para "lida" não obrigue a redesenhar a mensagem inteira.
  const tick = mine ? `<span class="tick"></span>` : '';
  const reply = canReply(m) ? `<button class="reply-btn" data-reply title="Responder" aria-label="Responder">${icons.reply}</button>` : '';

  const extra = [reactions && 'has-rx', m.deleted && 'deleted'].filter(Boolean).join(' ');
  return `<div class="${classes} ${extra}" data-id="${U.esc(m.id)}"><span class="swipe-ic">${icons.reply}</span>${avatar}
    <div class="bubble">${menuBtn}${sender}${quote}${content}<div class="msg-meta">${error}${flags}<span>${U.time(m.createdAt)}</span>${tick}</div>${reactions}</div>${reply}
  </div>`;
}

/**
 * Atualiza a lista na tela reaproveitando os elementos que não mudaram (por chave).
 * Antes, todo o HTML era substituído a cada mensagem: as imagens recarregavam e a
 * animação de entrada rodava em todos os balões, o que fazia a conversa "piscar".
 */
function patchChildren(box, items) {
  for (const el of [...box.children]) if (!el.dataset.key) el.remove();
  const old = new Map([...box.children].map((el) => [el.dataset.key, el]));
  const tpl = document.createElement('template');
  const byKey = new Map();
  let prev = null;
  for (const item of items) {
    let el = old.get(item.key);
    old.delete(item.key);
    if (!el || el._html !== item.html) {
      tpl.innerHTML = item.html;
      const fresh = tpl.content.firstElementChild;
      fresh.dataset.key = item.key;
      fresh._html = item.html;
      if (!el && item.enter) fresh.classList.add('enter');
      if (el) el.replaceWith(fresh);
      el = fresh;
    }
    const expected = prev ? prev.nextElementSibling : box.firstElementChild;
    if (expected !== el) box.insertBefore(el, expected);
    byKey.set(item.key, el);
    prev = el;
  }
  for (const el of old.values()) el.remove();
  return byKey;
}

function renderMessages({ toBottom = false, prepend = false } = {}) {
  const id = state.activeId;
  const box = $('#messages');
  if (!id || !state.messages.has(id)) return;
  const c = state.convs.get(id);
  const isGroup = c?.type === 'group';
  const list = state.messages.get(id);
  const sameConv = box.dataset.conv === String(id);
  const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 140;
  const prevTop = box.scrollTop;
  const prevHeight = box.scrollHeight;
  // Mensagem visível no topo: depois de inserir as antigas, ela precisa continuar no mesmo lugar
  const boxTop = box.getBoundingClientRect().top;
  const anchor = prepend ? [...box.children].find((n) => n.dataset.key?.startsWith('m-') && n.getBoundingClientRect().bottom > boxTop) : null;
  const anchorKey = anchor?.dataset.key;
  const anchorY = anchor?.getBoundingClientRect().top;

  const q = U.norm(state.msgQuery);
  const msgs = q ? list.filter((m) => m.type !== 'system' && U.norm(`${m.body} ${m.attachment?.name || ''}`).includes(q)) : list;

  const items = [{ key: 'notice', html: `<div class="notice"><span>${icons.check}Conversas protegidas no ambiente interno da Ruvolo</span></div>` }];
  if (state.hasMore.get(id) && !q) {
    items.push({ key: 'more', html: `<div class="loading-more">${state.loadingMore ? 'Carregando…' : 'Role para cima para ver mensagens anteriores'}</div>` });
  }

  const groupable = (a, b) =>
    a && b && a.type !== 'system' && b.type !== 'system' && a.senderId === b.senderId &&
    U.dayKey(a.createdAt) === U.dayKey(b.createdAt) && Math.abs(new Date(b.createdAt) - new Date(a.createdAt)) < 5 * 60 * 1000;
  // Só anima mensagens que acabaram de chegar na conversa que já está aberta
  const isFresh = (m) => sameConv && !prepend && Date.now() - new Date(m.createdAt).getTime() < 15000;
  const keyOf = (m) => `m-${m.clientId || m.id}`;

  let lastDay = null;
  msgs.forEach((m, i) => {
    const day = U.dayKey(m.createdAt);
    if (day !== lastDay) {
      items.push({ key: `day-${day}`, html: `<div class="day-sep"><span>${U.dayLabel(m.createdAt)}</span></div>` });
      lastDay = day;
    }
    if (m.type === 'system') {
      items.push({ key: keyOf(m), html: `<div class="sys"><span>${U.esc(m.body)}</span></div>` });
      return;
    }
    const prev = msgs[i - 1];
    const next = msgs[i + 1];
    const html = messageHtml(m, { first: !groupable(prev, m) || U.dayKey(prev.createdAt) !== day, last: !groupable(m, next), isGroup });
    items.push({ key: keyOf(m), html, enter: isFresh(m) });
  });

  if (q && !msgs.length) items.push({ key: 'no-result', html: `<div class="sys"><span>Nenhuma mensagem encontrada para "${U.esc(state.msgQuery)}"</span></div>` });
  if (!q && !list.filter((m) => m.type !== 'system').length) {
    items.push({ key: 'empty', html: `<div class="empty-chat"><span class="big">👋</span><strong>Diga olá!</strong><span>Envie a primeira mensagem desta conversa.</span></div>` });
  }

  const nodes = patchChildren(box, items);
  box.dataset.conv = String(id);
  syncVoiceUi();
  updateTicks(msgs, nodes, keyOf);

  const stick = toBottom || (nearBottom && !prepend);
  if (prepend) {
    // Corrige só a diferença: se o navegador já manteve a posição, não mexe
    // (mexer à toa atrapalha a rolagem suave da rodinha do mouse).
    // (a mensagem pode ter sido redesenhada; por isso procura pela chave)
    const now = anchorKey && [...box.children].find((n) => n.dataset.key === anchorKey);
    const diff = now ? now.getBoundingClientRect().top - anchorY : box.scrollHeight - prevHeight;
    if (Math.abs(diff) > 1) box.scrollTop += diff;
  } else if (stick) {
    box.scrollTop = box.scrollHeight;
    box.atBottom = true;
  } else box.scrollTop = prevTop;

  // Imagens que terminam de carregar só puxam para o fim se a pessoa ainda estiver lá
  $$('img', box).forEach((img) => {
    if (img.complete || img.waitingScroll) return;
    img.waitingScroll = true;
    img.addEventListener('load', () => {
      if (box.atBottom && box.dataset.conv === String(state.activeId)) box.scrollTop = box.scrollHeight;
    }, { once: true });
  });
}

/** Atualiza só os ícones de enviado/entregue/lido. */
function updateTicks(msgs, nodes, keyOf) {
  for (const m of msgs) {
    if (m.senderId !== state.me.id || m.type === 'system') continue;
    const tick = nodes.get(keyOf(m))?.querySelector('.tick');
    if (!tick) continue;
    const status = statusOf(m);
    if (tick._status === status) continue;
    tick._status = status;
    tick.className = `tick ${status}`;
    tick.innerHTML = tickIcon(status);
  }
}

/** Marca a conversa ativa como lida até a última mensagem. */
function markRead() {
  const id = state.activeId;
  if (!id || document.visibilityState !== 'visible' || !socket) return;
  const c = state.convs.get(id);
  const lastId = [...(state.messages.get(id) || [])].reverse().find((m) => typeof m.id === 'number')?.id;
  if (!c || !lastId) return;
  if (c.unread > 0 || (c.lastReadId || 0) < lastId) {
    socket.emit('read', { conversationId: id, messageId: lastId });
    c.unread = 0;
    c.lastReadId = lastId;
    renderList();
    updateBadges();
  }
}

/* ==========================================================================
 * Envio de mensagens e arquivos
 * ======================================================================== */
function makeTemp(conversationId, fields) {
  const clientId = U.uid();
  return {
    id: `tmp-${clientId}`,
    clientId,
    conversationId,
    senderId: state.me.id,
    senderName: state.me.name,
    senderColor: state.me.color,
    type: 'text',
    body: '',
    createdAt: new Date().toISOString(),
    pending: true,
    ...fields,
  };
}

function pushTemp(temp) {
  const list = state.messages.get(temp.conversationId);
  list.push(temp);
  const c = state.convs.get(temp.conversationId);
  c.lastMessage = temp;
  c.updatedAt = temp.createdAt;
  if (temp.conversationId === state.activeId) renderMessages({ toBottom: true });
  renderList();
}

function confirmTemp(temp, message) {
  const list = state.messages.get(temp.conversationId);
  if (list) insertMessage(list, message, temp.clientId);
  const c = state.convs.get(temp.conversationId);
  if (c && (c.lastMessage === temp || c.lastMessage?.clientId === temp.clientId)) c.lastMessage = message;
}

function failTemp(temp, err) {
  Object.assign(temp, { pending: false, failed: true, uploading: false });
  toast(err.message, 'error');
}

async function sendText() {
  const id = state.activeId;
  const input = $('#composer-input');
  const body = input.value.trim();
  if (!id || !body || !state.messages.has(id)) return;
  if (body.length > 4000) return toast('A mensagem pode ter no máximo 4000 caracteres.', 'error');
  input.value = '';
  autoGrow();
  stopTyping();
  state.drafts.delete(id);
  $('#emoji-panel').classList.add('hidden');

  const temp = makeTemp(id, { body, ...takeReply() });
  pushTemp(temp);
  await deliverText(temp);
}

async function deliverText(temp) {
  try {
    const message = await api.post(`/api/conversations/${temp.conversationId}/messages`, {
      body: temp.body,
      clientId: temp.clientId,
      replyToId: temp.replyToId || undefined,
    });
    confirmTemp(temp, message);
  } catch (err) {
    failTemp(temp, err);
  }
  if (temp.conversationId === state.activeId) renderMessages();
  renderList();
}

async function uploadFiles(files) {
  // A resposta (se houver) vale para o primeiro arquivo, como nos apps de mensagem
  let reply = takeReply();
  for (const file of files) {
    await uploadFile(file, reply);
    reply = {};
  }
}

async function uploadFile(file, reply = {}, extra = {}) {
  const id = state.activeId;
  if (!id || !state.messages.has(id)) return;
  const max = state.config.maxUploadMb || 25;
  if (file.size > max * 1024 * 1024) return toast(`"${file.name}" excede o limite de ${max} MB.`, 'error');

  const isImage = /^image\/(png|jpe?g|gif|webp|bmp)$/.test(file.type);
  const temp = makeTemp(id, {
    type: 'file',
    uploading: true,
    progress: 0,
    file,
    attachment: {
      name: file.name || 'imagem.png',
      size: file.size,
      mime: file.type,
      duration: extra.duration ?? null,
      localUrl: isImage || /^audio\//.test(file.type) ? URL.createObjectURL(file) : null,
    },
    ...reply,
  });
  pushTemp(temp);
  await deliverFile(temp);
}

async function deliverFile(temp) {
  const form = new FormData();
  form.append('clientId', temp.clientId);
  form.append('caption', '');
  if (temp.replyToId) form.append('replyToId', String(temp.replyToId));
  if (temp.attachment.duration != null) form.append('duration', String(temp.attachment.duration));
  form.append('file', temp.file, temp.attachment.name);
  try {
    const message = await api.upload(`/api/conversations/${temp.conversationId}/attachments`, form, (p) => {
      temp.progress = p;
      const bar = document.querySelector(`[data-id="${CSS.escape(temp.id)}"] .progress > span`);
      if (bar) bar.style.width = `${Math.round(p * 100)}%`;
    });
    confirmTemp(temp, message);
  } catch (err) {
    failTemp(temp, err);
  }
  if (temp.conversationId === state.activeId) renderMessages();
  renderList();
}

function retry(messageId) {
  const list = state.messages.get(state.activeId) || [];
  const temp = list.find((m) => String(m.id) === messageId && m.failed);
  if (!temp) return;
  Object.assign(temp, { failed: false, pending: true, createdAt: new Date().toISOString() });
  if (temp.file) {
    temp.uploading = true;
    temp.progress = 0;
  }
  renderMessages();
  if (temp.file) deliverFile(temp);
  else deliverText(temp);
}

/* ==========================================================================
 * Responder mensagens
 * ======================================================================== */
function startReply(messageId) {
  const m = (state.messages.get(state.activeId) || []).find((x) => x.id === messageId);
  if (!canReply(m)) return;
  state.reply = m;
  const r = replyFrom(m);
  const mineQuote = r.senderId === state.me.id;
  const quote = $('#reply-quote');
  quote.style.setProperty('--qc', mineQuote ? 'var(--primary)' : r.senderColor || 'var(--primary)');
  quote.innerHTML = `<strong>${U.esc(mineQuote ? 'Você' : r.senderName || 'Usuário removido')}</strong><span>${U.esc(snippetOf(r))}</span>`;
  $('#reply-bar').classList.remove('hidden');
  const box = $('#messages');
  const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 140;
  if (atBottom) box.scrollTop = box.scrollHeight;
  $('#composer-input').focus();
}

function cancelReply() {
  state.reply = null;
  $('#reply-bar').classList.add('hidden');
}

/** Consome a resposta pendente e devolve os campos para a mensagem otimista. */
function takeReply() {
  const m = state.reply;
  cancelReply();
  return m ? { replyToId: m.id, replyTo: replyFrom(m) } : {};
}

/** Rola até a mensagem citada (carregando mensagens antigas se preciso) e a destaca. */
async function jumpToMessage(messageId) {
  const id = state.activeId;
  if (state.msgQuery) closeMsgSearch();
  const has = () => (state.messages.get(id) || []).some((m) => m.id === messageId);
  for (let i = 0; i < 20 && !has() && state.hasMore.get(id) && state.activeId === id; i++) await loadOlder({ force: true });
  const el = $(`#messages [data-id="${messageId}"]`);
  if (!el) return toast('A mensagem original não está mais disponível.');
  el.scrollIntoView({ block: 'center', behavior: 'smooth' });
  el.classList.remove('flash');
  void el.offsetWidth;
  el.classList.add('flash');
  setTimeout(() => el.classList.remove('flash'), 1700);
}

/** Arrastar uma mensagem para o lado (dedo ou mouse) para respondê-la. */
function bindSwipeToReply(box) {
  const THRESHOLD = 60;
  let drag = null;
  let suppressClick = false;

  box.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || e.target.closest('a, button, input, .quote, video, audio')) return;
    const el = e.target.closest('.msg');
    if (!el || !el.querySelector('[data-reply]')) return;
    drag = { el, id: e.pointerId, x: e.clientX, y: e.clientY, dx: 0, active: false };
  });

  box.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const dx = e.clientX - drag.x;
    const dy = e.clientY - drag.y;
    if (!drag.active) {
      if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) return (drag = null);
      if (dx < 12 || dx < Math.abs(dy) * 1.5) return;
      drag.active = true;
      box.classList.add('swiping');
      window.getSelection()?.removeAllRanges();
      try {
        box.setPointerCapture(e.pointerId);
      } catch {
        /* ignore */
      }
    }
    drag.dx = Math.max(0, Math.min(dx - 12, 90));
    drag.el.style.setProperty('--swipe', `${drag.dx}px`);
    drag.el.style.setProperty('--swipe-p', String(Math.min(drag.dx / THRESHOLD, 1)));
    const ready = drag.dx >= THRESHOLD;
    if (ready && !drag.el.classList.contains('swipe-ready')) navigator.vibrate?.(12);
    drag.el.classList.toggle('swipe-ready', ready);
  });

  const finish = (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const { el, dx, active } = drag;
    drag = null;
    if (!active) return;
    box.classList.remove('swiping');
    suppressClick = true;
    setTimeout(() => (suppressClick = false), 0);
    el.classList.add('swipe-back');
    el.style.setProperty('--swipe', '0px');
    el.style.setProperty('--swipe-p', '0');
    setTimeout(() => el.classList.remove('swipe-back', 'swipe-ready'), 220);
    if (dx >= THRESHOLD) startReply(Number(el.dataset.id));
  };
  box.addEventListener('pointerup', finish);
  box.addEventListener('pointercancel', finish);
  box.addEventListener('click', (e) => {
    if (!suppressClick) return;
    e.preventDefault();
    e.stopPropagation();
  }, true);
}

/* ==========================================================================
 * Menu da mensagem: reações, copiar, baixar, encaminhar, fixar, favoritar,
 * denunciar e apagar
 * ======================================================================== */
const findMessage = (id) => (state.messages.get(state.activeId) || []).find((x) => x.id === id);

function openMessageMenu(el, point = null, { reactOnly = false } = {}) {
  const m = findMessage(Number(el.dataset.id));
  if (!m || typeof m.id !== 'number' || m.deleted || m.type === 'system') return;
  const mine = m.senderId === state.me.id;
  const myReaction = m.reactions?.find((g) => g.userIds.includes(state.me.id))?.emoji;

  const header = document.createElement('div');
  header.className = 'rx-bar';
  const renderQuick = () => {
    header.innerHTML =
      QUICK_REACTIONS.map((e) => `<button type="button" data-pick="${e}" class="${e === myReaction ? 'on' : ''}" aria-label="Reagir com ${e}">${e}</button>`).join('') +
      `<button type="button" data-more class="rx-more" title="Mais reações" aria-label="Mais reações">${icons.plus}</button>`;
  };
  const renderAll = () => {
    header.classList.add('all');
    header.innerHTML = MORE_REACTIONS.map((e) => `<button type="button" data-pick="${e}" class="${e === myReaction ? 'on' : ''}">${e}</button>`).join('');
  };
  if (reactOnly) renderAll();
  else renderQuick();
  header.addEventListener('click', (e) => {
    if (e.target.closest('[data-more]')) return renderAll();
    const pick = e.target.closest('[data-pick]');
    if (!pick) return;
    closeMenu();
    react(m, pick.dataset.pick === myReaction ? '' : pick.dataset.pick);
  });

  const a = m.attachment;
  const items = reactOnly ? [] : [
    { text: 'Responder', icon: 'reply', action: () => startReply(m.id) },
    ...(m.body ? [{ text: 'Copiar', icon: 'copy', action: () => copyText(m.body) }] : []),
    { text: 'Reagir', icon: 'smilePlus', action: () => openMessageMenuAll(el, point) },
    ...(a?.url ? [{ text: 'Baixar', icon: 'download', action: () => download(a) }] : []),
    { text: 'Encaminhar', icon: 'forward', action: () => openForward(m) },
    { text: m.pinnedAt ? 'Desafixar' : 'Fixar', icon: 'pin', action: () => setPinned(m, !m.pinnedAt) },
    { text: state.starred.has(m.id) ? 'Desfavoritar' : 'Favoritar', icon: 'star', action: () => toggleStar(m) },
    '-',
    ...(!mine ? [{ text: 'Denunciar', icon: 'flag', danger: true, action: () => openReport(m) }] : []),
    ...(mine || state.me.role === 'admin' ? [{ text: mine ? 'Apagar para todos' : 'Apagar (administrador)', icon: 'trash', danger: true, action: () => deleteMsg(m) }] : []),
  ];
  const anchor = el.querySelector('.bubble');
  const r = anchor.getBoundingClientRect();
  openMenu(anchor, items, { header, className: `msg-menu${reactOnly ? ' react-only' : ''}`, point: point || { x: m.senderId === state.me.id ? r.right - 240 : r.left, y: r.top + 22 } });
}

/** "Reagir" no menu: abre só o painel com todos os emojis. Espera o clique
 * atual terminar, senão o próprio clique fecharia o painel recém-aberto. */
function openMessageMenuAll(el, point) {
  setTimeout(() => openMessageMenu(el, point, { reactOnly: true }), 0);
}

async function react(m, emoji) {
  try {
    onMessageUpdated({ message: await api.put(`/api/messages/${m.id}/reaction`, { emoji }) });
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast('Mensagem copiada.');
  } catch {
    toast('Não foi possível copiar.', 'error');
  }
}

function download(a) {
  const link = Object.assign(document.createElement('a'), { href: `${a.url}?download=1`, download: a.name || '' });
  document.body.append(link);
  link.click();
  link.remove();
}

/* ==========================================================================
 * Visualizador de imagens em tela cheia (estilo WhatsApp)
 * ======================================================================== */
const IMAGE_MIME = /^image\/(png|jpe?g|gif|webp|bmp)$/;
const imageUrl = (m) => m.attachment?.localUrl || m.attachment?.url || '';

function openViewer(msgId) {
  closeMenu();
  const list = (state.messages.get(state.activeId) || []).filter(
    (m) => !m.deleted && m.attachment && IMAGE_MIME.test(m.attachment.mime || '') && imageUrl(m),
  );
  let index = list.findIndex((m) => String(m.id) === String(msgId) || String(m.clientId) === String(msgId));
  if (index < 0) return;

  const root = document.createElement('div');
  root.className = 'viewer';
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-modal', 'true');
  root.setAttribute('aria-label', 'Visualizar imagem');
  root.innerHTML = `
    <header class="viewer-bar">
      <div class="viewer-who"></div>
      <span class="viewer-count"></span>
      <a class="icon-btn" data-v="download" title="Baixar" aria-label="Baixar imagem">${icons.download}</a>
      <button class="icon-btn" data-v="close" title="Fechar (Esc)" aria-label="Fechar">${icons.x}</button>
    </header>
    <div class="viewer-stage">
      <button class="viewer-nav prev" data-v="prev" aria-label="Imagem anterior">${icons.chevronLeft}</button>
      <img class="viewer-img" alt="" draggable="false">
      <button class="viewer-nav next" data-v="next" aria-label="Próxima imagem">${icons.chevronRight}</button>
    </div>
    <div class="viewer-caption"></div>
    <div class="viewer-thumbs"></div>`;

  const img = $('.viewer-img', root);
  const thumbs = $('.viewer-thumbs', root);
  thumbs.innerHTML = list
    .map((m, i) => `<button data-i="${i}" aria-label="Imagem ${i + 1}"><img src="${U.esc(imageUrl(m))}" alt="" loading="lazy"></button>`)
    .join('');
  if (list.length < 2) thumbs.classList.add('hidden');

  const setZoom = (on, x = 50, y = 50) => {
    img.classList.toggle('zoomed', on);
    img.style.transformOrigin = `${x}% ${y}%`;
  };

  const show = (i) => {
    index = (i + list.length) % list.length;
    const m = list[index];
    const a = m.attachment;
    setZoom(false);
    img.src = imageUrl(m);
    img.alt = a.name || 'Imagem';
    const who = m.senderId === state.me.id ? 'Você' : m.senderName || 'Usuário';
    $('.viewer-who', root).innerHTML =
      avatarHtml({ name: m.senderId === state.me.id ? state.me.name : m.senderName, color: m.senderId === state.me.id ? state.me.color : m.senderColor, size: 36 }) +
      `<div><strong>${U.esc(who)}</strong><span>${U.esc(U.dayLabel(m.createdAt))} às ${U.esc(U.time(m.createdAt))}</span></div>`;
    $('.viewer-count', root).textContent = list.length > 1 ? `${index + 1} de ${list.length}` : '';
    const dl = $('[data-v=download]', root);
    if (a.url) {
      dl.href = `${a.url}?download=1`;
      dl.setAttribute('download', a.name || '');
      dl.classList.remove('hidden');
    } else dl.classList.add('hidden');
    $('.viewer-caption', root).textContent = m.body || '';
    $('.viewer-caption', root).classList.toggle('hidden', !m.body);
    root.classList.toggle('single', list.length < 2);
    thumbs.querySelectorAll('button').forEach((b, j) => b.classList.toggle('on', j === index));
    thumbs.children[index]?.scrollIntoView({ block: 'nearest', inline: 'center' });
  };

  let closed = false;
  const close = (fromHistory = false) => {
    if (closed) return;
    closed = true;
    window.removeEventListener('keydown', onKey, true);
    window.removeEventListener('popstate', onPop);
    root.classList.add('closing');
    setTimeout(() => root.remove(), 160);
    if (!fromHistory && history.state?.viewer) history.back();
  };
  const onPop = () => close(true);
  const onKey = (e) => {
    if (e.key === 'Escape') close();
    else if (e.key === 'ArrowLeft') show(index - 1);
    else if (e.key === 'ArrowRight') show(index + 1);
    else return;
    e.preventDefault();
    e.stopImmediatePropagation();
  };

  root.addEventListener('click', (e) => {
    const t = e.target.closest('[data-v], [data-i]');
    if (t?.dataset.i) return show(Number(t.dataset.i));
    const act = t?.dataset.v;
    if (act === 'close') return close();
    if (act === 'prev') return show(index - 1);
    if (act === 'next') return show(index + 1);
    if (act === 'download') return;
    if (e.target === img) {
      if (swiped) return;
      const r = img.getBoundingClientRect();
      return setZoom(!img.classList.contains('zoomed'), ((e.clientX - r.left) / r.width) * 100, ((e.clientY - r.top) / r.height) * 100);
    }
    // Clique fora da imagem fecha
    if (e.target.closest('.viewer-stage') || e.target === root) close();
  });

  // Gestos: arrastar para os lados troca de imagem, para baixo fecha
  let start = null;
  let swiped = false;
  const stage = $('.viewer-stage', root);
  stage.addEventListener('pointerdown', (e) => {
    swiped = false;
    if (img.classList.contains('zoomed') || e.target.closest('button')) return;
    start = { x: e.clientX, y: e.clientY };
  });
  stage.addEventListener('pointermove', (e) => {
    if (!start) return;
    const dx = e.clientX - start.x;
    const dy = e.clientY - start.y;
    if (Math.abs(dx) > 8 || Math.abs(dy) > 8) swiped = true;
    img.style.transition = 'none';
    img.style.transform = Math.abs(dx) > Math.abs(dy) ? `translateX(${dx}px)` : `translateY(${Math.max(0, dy)}px)`;
    root.style.setProperty('--fade', Math.abs(dy) > Math.abs(dx) ? String(Math.max(0.3, 1 - Math.max(0, dy) / 400)) : '1');
  });
  const endSwipe = (e) => {
    if (!start) return;
    const dx = e.clientX - start.x;
    const dy = e.clientY - start.y;
    start = null;
    img.style.transition = '';
    img.style.transform = '';
    root.style.removeProperty('--fade');
    if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) && list.length > 1) show(index + (dx < 0 ? 1 : -1));
    else if (dy > 110 && dy > Math.abs(dx)) close();
  };
  stage.addEventListener('pointerup', endSwipe);
  stage.addEventListener('pointercancel', endSwipe);

  window.addEventListener('keydown', onKey, true);
  // No celular, o botão "voltar" fecha a imagem em vez de sair da conversa
  history.pushState({ ...(history.state || {}), viewer: true }, '');
  window.addEventListener('popstate', onPop);
  document.body.append(root);
  show(index);
  $('[data-v=close]', root).focus();
}

/* ==========================================================================
 * Aplicativo para celular
 * ======================================================================== */
const IN_APP = navigator.userAgent.includes('RuvoloApp');
/** Versão do app instalado (vem no User-Agent: "RuvoloApp/1.1.0"). */
const APP_VERSION = (/RuvoloApp\/([\d.]+)/.exec(navigator.userAgent) || [])[1] || null;
const PUSH_TOKEN_KEY = 'ruvolo.pushToken';
/** Plugin de notificações do app (só existe a partir da versão 1.1 do app). */
const nativePush = () => (IN_APP && window.Capacitor?.Plugins?.PushNotifications) || null;

const versionParts = (v) => String(v || '').split('.').map((n) => Number(n) || 0);
function isNewerVersion(a, b) {
  const x = versionParts(a);
  const y = versionParts(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return false;
}

/*
 * Notificações estilo WhatsApp: o celular se registra no Firebase e o servidor
 * avisa cada mensagem nova, mesmo com o app fechado. Tocar na notificação abre a conversa.
 */
let pushStarted = false;
async function initPush() {
  const P = nativePush();
  if (!P || pushStarted) return;
  pushStarted = true;
  try {
    await P.addListener('registration', ({ value }) => {
      if (!value) return;
      localStorage.setItem(PUSH_TOKEN_KEY, value);
      api.post('/api/push/token', { token: value }).catch(() => {});
    });
    await P.addListener('registrationError', (e) => console.warn('Notificações:', e?.error || e));
    await P.addListener('pushNotificationActionPerformed', ({ notification }) => {
      const id = Number(notification?.data?.conversationId);
      if (id) navigate(id);
    });
    let perm = await P.checkPermissions();
    if (perm.receive !== 'granted' && perm.receive !== 'denied') perm = await P.requestPermissions();
    if (perm.receive !== 'granted') {
      if (!localStorage.getItem('ruvolo.pushDeniedTip')) {
        localStorage.setItem('ruvolo.pushDeniedTip', '1');
        toast('Para receber notificações, permita as notificações do app Ruvolo nas configurações do celular.');
      }
      return;
    }
    await P.register();
  } catch (error) {
    console.warn('Notificações indisponíveis:', error);
  }
}

/** Ao abrir uma conversa, some a notificação dela da barra do celular. */
function clearPushFor(id) {
  const P = nativePush();
  if (!P || !id) return;
  P.removeDeliveredNotifications({ notifications: [{ id: 0, tag: `conv-${id}` }] }).catch?.(() => {});
}

/** O app instalado é antigo: oferece a versão nova publicada pelo administrador. */
function checkAppUpdate() {
  const a = state.app;
  if (!IN_APP || !a?.available || !a.versionName || !APP_VERSION || !isNewerVersion(a.versionName, APP_VERSION)) return;
  const key = `ruvolo.updateAsked.${a.versionName}`;
  if (sessionStorage.getItem(key)) return;
  sessionStorage.setItem(key, '1');
  openModal(
    'Nova versão do aplicativo',
    `<div class="app-download">
      <div class="app-download-hero"><img src="/img/icon.svg" alt="" width="64" height="64">
        <div><strong>Versão ${U.esc(a.versionName)} disponível</strong><span>Você está usando a versão ${U.esc(APP_VERSION)}</span></div></div>
      <p class="app-note">A nova versão traz <strong>notificações de mensagens com o app fechado</strong>, como no WhatsApp.</p>
      <a class="btn primary app-download-btn" href="/api/app/android" download="Ruvolo-Chat.apk">${icons.download}Baixar atualização</a>
      <ol class="app-steps">
        <li>Quando o download terminar, toque na notificação <strong>Ruvolo-Chat.apk</strong> (ou abra a pasta Downloads).</li>
        <li>Toque em <strong>Atualizar</strong>. Suas conversas continuam iguais.</li>
      </ol>
    </div>`,
    { width: 460 },
  );
}

async function logout() {
  // Este celular deixa de receber notificações desta conta
  const token = localStorage.getItem(PUSH_TOKEN_KEY);
  if (token) await api.post('/api/push/token/remove', { token }).catch(() => {});
  localStorage.removeItem(PUSH_TOKEN_KEY);
  await api.post('/api/auth/logout').catch(() => {});
  location.hash = '';
  location.reload();
}

async function loadAppStatus() {
  try {
    state.app = await api.get('/api/app/status');
  } catch {
    state.app = null;
    return;
  }
  // Dentro do app: quem não foi liberado não usa o chat por ele
  $('#app-blocked')?.remove();
  if (IN_APP && !state.app.allowedInApp) {
    const el = document.createElement('div');
    el.id = 'app-blocked';
    el.className = 'app-blocked';
    el.innerHTML = `<div class="app-blocked-card"><div class="app-ic">${icons.smartphone}</div>
      <h2>Acesso pelo aplicativo não liberado</h2>
      <p>O administrador ainda não liberou o aplicativo para a sua conta. Você continua podendo usar o chat pelo navegador.</p>
      <button class="btn primary" data-retry>Verificar novamente</button>
      <button class="btn ghost" data-logout>Sair da conta</button></div>`;
    el.querySelector('[data-retry]').addEventListener('click', async () => {
      await loadAppStatus();
      if (state.app?.allowedInApp) location.reload();
      else toast('Seu acesso pelo aplicativo ainda não foi liberado.');
    });
    el.querySelector('[data-logout]').addEventListener('click', logout);
    document.body.append(el);
  }
}

function openAppDownload() {
  const a = state.app;
  if (!a?.available) return toast('O download do aplicativo não está liberado para você.', 'error');
  const android = /android/i.test(navigator.userAgent);
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent);
  openModal(
    'Aplicativo para celular',
    `<div class="app-download">
      <div class="app-download-hero"><img src="/img/icon.svg" alt="" width="64" height="64">
        <div><strong>Ruvolo • Conexão Interna</strong><span>Android${a.versionName ? ` • versão ${U.esc(a.versionName)}` : ''} • ${U.fileSize(a.size)}</span></div></div>
      ${ios ? '<p class="app-note">O aplicativo está disponível apenas para <strong>Android</strong>. No iPhone, continue usando o chat pelo navegador (Safari).</p>' : ''}
      ${!android && !ios ? '<p class="app-note">Abra o chat <strong>no navegador do seu celular Android</strong>, entre com sua conta e baixe por lá. Se preferir, baixe aqui e envie o arquivo para o celular.</p>' : ''}
      <a class="btn primary app-download-btn" href="/api/app/android" download="Ruvolo-Chat.apk">${icons.download}Baixar o aplicativo (Android)</a>
      <ol class="app-steps">
        <li>Toque no arquivo <strong>Ruvolo-Chat.apk</strong> quando o download terminar.</li>
        <li>Se o Android pedir, permita <strong>“instalar apps desta fonte”</strong> para o navegador.</li>
        <li>Toque em <strong>Instalar</strong> e depois abra o app <strong>Ruvolo</strong>.</li>
        <li>Entre com o mesmo e-mail e senha do chat.</li>
      </ol>
      <p class="muted app-small">Este app é de uso interno da Ruvolo e não está na Play Store. Por isso o Android pede essa confirmação.</p>
    </div>`,
    { width: 460 },
  );
}

/* ==========================================================================
 * Ramal
 * ======================================================================== */
const personSub = (u) => [u.department || (u.extension ? '' : u.email), u.extension ? `Ramal ${u.extension}` : ''].filter(Boolean).join(' • ');

async function copyExtension(u) {
  try {
    await navigator.clipboard.writeText(u.extension);
    toast(`Ramal de ${U.firstName(u.name)} (${u.extension}) copiado.`);
  } catch {
    toast(`Ramal de ${U.firstName(u.name)}: ${u.extension}`);
  }
}

/** Lista de ramais de todos os colaboradores, com busca. */
function openExtensions() {
  const root = document.createElement('div');
  root.style.display = 'contents';
  root.innerHTML = `<div class="search in-modal">${icons.search}<input class="picker-search" type="search" placeholder="Buscar por nome, setor ou ramal" aria-label="Buscar ramal" autocomplete="off"></div>
    <ul class="people ext-list"></ul>`;
  const input = $('input', root);
  const list = $('ul', root);
  const people = [...state.users.values()].filter((u) => u.active !== false).sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
  const render = () => {
    const q = U.norm(input.value);
    const found = people.filter((u) => U.norm(`${u.name} ${u.department} ${u.extension || ''}`).includes(q));
    list.innerHTML = found.length
      ? found
          .map(
            (u) => `<li class="person" data-id="${u.id}">
              ${avatarHtml({ name: u.name, color: u.color, size: 42, online: u.online, status: u.status })}
              <div class="member-info"><strong>${U.esc(u.name)}${u.id === state.me.id ? ' (você)' : ''}</strong><small>${U.esc(u.department || 'Setor não informado')}</small></div>
              ${u.extension
                ? `<button class="ext-chip" data-copy="${u.id}" title="Copiar o ramal">${icons.phone}<span>${U.esc(u.extension)}</span></button>`
                : '<span class="ext-none">sem ramal</span>'}
            </li>`,
          )
          .join('')
      : '<li class="list-empty">Ninguém encontrado.</li>';
  };
  render();
  input.addEventListener('input', render);
  const { close } = openModal('Lista de ramais', root, { width: 520 });
  list.addEventListener('click', (e) => {
    const copy = e.target.closest('[data-copy]');
    if (copy) return copyExtension(state.users.get(Number(copy.dataset.copy)));
    const li = e.target.closest('[data-id]');
    if (!li || Number(li.dataset.id) === state.me.id) return;
    close();
    openDirectWith(Number(li.dataset.id));
  });
}

async function openDirectWith(userId) {
  try {
    const conv = await api.post('/api/conversations/direct', { userId });
    state.convs.set(conv.id, { ...state.convs.get(conv.id), ...conv });
    navigate(conv.id);
  } catch (err) {
    toast(err.message, 'error');
  }
}

/* ==========================================================================
 * Mensagens de voz: player
 * ======================================================================== */
const isVoice = (a) => Boolean(a && /^audio\//.test(a.mime || ''));
const fmtDur = (sec) => {
  const s = Math.max(0, Math.round(sec || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

function voiceHtml(m, url, mine) {
  const who = mine ? state.me : { name: m.senderName, color: m.senderColor };
  const dur = m.attachment.duration || 0;
  return `<div class="voice" data-mid="${U.esc(String(m.clientId || m.id))}" data-src="${U.esc(url)}" data-dur="${dur}">
    <button type="button" class="voice-play" data-voice-play aria-label="Reproduzir áudio">${icons.play}</button>
    <div class="voice-track">
      <input type="range" class="voice-seek" min="0" max="1000" value="0" step="1" aria-label="Posição do áudio">
      <div class="voice-meta"><span class="voice-time">${dur ? fmtDur(dur) : '0:00'}</span><button type="button" class="voice-speed" data-voice-speed hidden>1x</button></div>
    </div>
    <div class="voice-av">${avatarHtml({ name: who.name, color: who.color, size: 44 })}<span class="voice-mic">${icons.mic}</span></div>
  </div>`;
}

const voice = { audio: null, mid: null, src: '', speed: 1, blobs: new Map() };

function voiceDuration(el) {
  const d = voice.audio?.duration;
  return Number.isFinite(d) && d > 0 ? d : Number(el?.dataset.dur) || 0;
}

/** Atualiza na tela o áudio que está tocando (o balão pode ter sido redesenhado). */
function syncVoiceUi() {
  document.querySelectorAll('.voice').forEach((el) => {
    const active = voice.audio && el.dataset.mid === voice.mid;
    const playing = active && !voice.audio.paused;
    el.classList.toggle('playing', Boolean(playing));
    el.querySelector('.voice-play').innerHTML = playing ? icons.pause : icons.play;
    el.querySelector('.voice-play').setAttribute('aria-label', playing ? 'Pausar áudio' : 'Reproduzir áudio');
    const speed = el.querySelector('.voice-speed');
    speed.hidden = !active;
    speed.textContent = `${String(voice.speed).replace('.', ',')}x`;
    const seek = el.querySelector('.voice-seek');
    const time = el.querySelector('.voice-time');
    if (active) {
      const total = voiceDuration(el);
      const cur = voice.audio.currentTime || 0;
      if (!seek.matches(':active')) seek.value = total ? Math.min(1000, Math.round((cur / total) * 1000)) : 0;
      time.textContent = fmtDur(cur > 0 || playing ? cur : total);
    } else {
      seek.value = 0;
      time.textContent = fmtDur(Number(el.dataset.dur) || 0);
    }
    seek.style.setProperty('--p', `${seek.value / 10}%`);
  });
}

async function voiceSource(src) {
  if (src.startsWith('blob:')) return src;
  if (voice.blobs.has(src)) return voice.blobs.get(src);
  // Baixa o áudio inteiro: assim avançar/voltar funciona em qualquer navegador
  const res = await fetch(src, { credentials: 'same-origin' });
  if (!res.ok) throw new Error('Não foi possível carregar o áudio.');
  const url = URL.createObjectURL(await res.blob());
  voice.blobs.set(src, url);
  return url;
}

async function toggleVoice(el) {
  if (!el) return;
  if (voice.audio && voice.mid === el.dataset.mid) {
    if (voice.audio.paused) voice.audio.play().catch(() => {});
    else voice.audio.pause();
    return;
  }
  voice.audio?.pause();
  const mid = el.dataset.mid;
  voice.mid = mid;
  el.classList.add('loading');
  try {
    const src = await voiceSource(el.dataset.src);
    if (voice.mid !== mid) return;
    const audio = new Audio(src);
    audio.playbackRate = voice.speed;
    voice.audio = audio;
    audio.addEventListener('timeupdate', syncVoiceUi);
    audio.addEventListener('play', syncVoiceUi);
    audio.addEventListener('pause', syncVoiceUi);
    audio.addEventListener('loadedmetadata', syncVoiceUi);
    audio.addEventListener('ended', () => {
      audio.currentTime = 0;
      voice.audio = null;
      voice.mid = null;
      syncVoiceUi();
      playNextVoice(mid);
    });
    await audio.play();
  } catch (err) {
    voice.mid = null;
    toast(err.message || 'Não foi possível tocar o áudio.', 'error');
  } finally {
    document.querySelectorAll('.voice.loading').forEach((x) => x.classList.remove('loading'));
    syncVoiceUi();
  }
}

/** Como no WhatsApp: ao terminar, toca o próximo áudio seguido da mesma conversa. */
function playNextVoice(mid) {
  const all = [...document.querySelectorAll('#messages .msg')];
  const i = all.findIndex((x) => x.querySelector(`.voice[data-mid="${CSS.escape(mid)}"]`));
  const next = all[i + 1]?.querySelector('.voice');
  if (i >= 0 && next) toggleVoice(next);
}

function cycleVoiceSpeed() {
  voice.speed = voice.speed === 1 ? 1.5 : voice.speed === 1.5 ? 2 : 1;
  if (voice.audio) voice.audio.playbackRate = voice.speed;
  syncVoiceUi();
}

function seekVoice(el, value) {
  if (!voice.audio || voice.mid !== el.dataset.mid) return;
  const total = voiceDuration(el);
  if (total) voice.audio.currentTime = (value / 1000) * total;
  syncVoiceUi();
}

/* ==========================================================================
 * Mensagens de voz: gravação
 * ======================================================================== */
const MAX_RECORDING = 10 * 60; // 10 minutos
const rec = { recorder: null, stream: null, chunks: [], startedAt: 0, timer: null, conv: null, mime: '' };

async function startRecording() {
  if (rec.recorder || !state.activeId) return;
  if (!window.isSecureContext) return toast('Para gravar áudio, o chat precisa ser acessado por HTTPS.', 'error');
  if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) return toast('Este navegador não permite gravar áudio.', 'error');
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
  } catch (err) {
    const denied = err.name === 'NotAllowedError' || err.name === 'SecurityError';
    return toast(denied ? 'Permita o uso do microfone no navegador para gravar áudio.' : 'Nenhum microfone encontrado.', 'error');
  }
  const mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'].find((t) => MediaRecorder.isTypeSupported?.(t)) || '';
  const recorder = new MediaRecorder(stream, mime ? { mimeType: mime, audioBitsPerSecond: 32000 } : undefined);
  Object.assign(rec, { recorder, stream, chunks: [], startedAt: Date.now(), conv: state.activeId, mime: recorder.mimeType || mime || 'audio/webm' });
  recorder.addEventListener('dataavailable', (e) => e.data.size && rec.chunks.push(e.data));
  recorder.start(250);
  voice.audio?.pause();
  $('.composer').classList.add('recording');
  $('#rec-bar').classList.remove('hidden');
  $('#emoji-panel').classList.add('hidden');
  const tick = () => {
    const sec = (Date.now() - rec.startedAt) / 1000;
    $('#rec-time').textContent = fmtDur(Math.floor(sec));
    if (sec >= MAX_RECORDING) stopRecording(true);
  };
  tick();
  rec.timer = setInterval(tick, 250);
}

function stopRecording(send) {
  const { recorder, stream, conv } = rec;
  if (!recorder) return;
  clearInterval(rec.timer);
  const seconds = (Date.now() - rec.startedAt) / 1000;
  rec.recorder = null;
  $('.composer').classList.remove('recording');
  $('#rec-bar').classList.add('hidden');
  recorder.addEventListener(
    'stop',
    () => {
      stream.getTracks().forEach((t) => t.stop());
      if (!send) return;
      if (seconds < 1) return toast('Áudio muito curto. Toque no microfone, fale e depois envie.');
      if (state.activeId !== conv) return;
      const type = rec.mime.split(';')[0];
      const ext = type.includes('mp4') ? 'm4a' : type.includes('ogg') ? 'ogg' : 'webm';
      const stamp = new Date().toLocaleString('pt-BR').replace(/[/:]/g, '-').replace(', ', ' às ');
      const file = new File(rec.chunks, `Áudio ${stamp}.${ext}`, { type });
      uploadFile(file, takeReply(), { duration: Math.round(seconds) });
    },
    { once: true },
  );
  recorder.stop();
}

async function setPinned(m, pinned) {
  try {
    onPinsUpdated({ conversationId: m.conversationId, pinned: await api.put(`/api/messages/${m.id}/pin`, { pinned }) });
    toast(pinned ? 'Mensagem fixada no topo da conversa.' : 'Mensagem desafixada.');
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function toggleStar(m) {
  const starred = !state.starred.has(m.id);
  try {
    await api.put(`/api/messages/${m.id}/star`, { starred });
    if (starred) state.starred.add(m.id);
    else state.starred.delete(m.id);
    renderMessages();
    toast(starred ? 'Adicionada às favoritas.' : 'Removida das favoritas.');
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function deleteMsg(m) {
  const mine = m.senderId === state.me.id;
  const text = mine
    ? 'Apagar esta mensagem para todos? Ela será substituída por "Esta mensagem foi apagada".'
    : `Apagar a mensagem de ${m.senderName} para todos (ação de administrador)?`;
  if (!(await confirmDialog(text, 'Apagar', true))) return;
  try {
    onMessageUpdated({ message: await api.del(`/api/messages/${m.id}`) });
  } catch (err) {
    toast(err.message, 'error');
  }
}

function openReport(m) {
  const reasons = ['Conteúdo ofensivo ou assédio', 'Informação confidencial exposta', 'Spam ou propaganda', 'Outro motivo'];
  const { body, close } = openModal(
    'Denunciar mensagem',
    `<form class="report-form">
      <p class="modal-text">A denúncia vai para os administradores do sistema, junto com uma cópia desta mensagem. ${U.esc(U.firstName(m.senderName))} não fica sabendo quem denunciou.</p>
      <div class="quote" style="--qc:${U.esc(m.senderColor || 'var(--primary)')}"><strong>${U.esc(m.senderName)}</strong><span>${U.esc(snippetOf(m))}</span></div>
      <div class="radio-list">${reasons.map((r, i) => `<label class="check-row"><input type="radio" name="kind" value="${U.esc(r)}" ${i === 0 ? 'checked' : ''}> ${U.esc(r)}</label>`).join('')}</div>
      <label>Detalhes (opcional)<input name="details" maxlength="250" placeholder="Conte o que aconteceu"></label>
      <p class="form-error"></p>
      <div class="modal-actions"><button type="button" class="btn ghost" data-close>Cancelar</button><button class="btn danger" type="submit">Enviar denúncia</button></div>
    </form>`,
    { width: 460 },
  );
  const form = body.querySelector('form');
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const data = Object.fromEntries(new FormData(form));
    try {
      await api.post(`/api/messages/${m.id}/report`, { reason: data.details ? `${data.kind}: ${data.details}` : data.kind });
      close();
      toast('Denúncia enviada aos administradores. Obrigado!');
    } catch (err) {
      form.querySelector('.form-error').textContent = err.message;
    }
  });
}

function openForward(m) {
  const convs = [...state.convs.values()]
    .filter((c) => c.type === 'group' || state.users.get(c.peerId)?.active !== false)
    .sort((a, b) => (b.lastMessage?.createdAt || b.updatedAt || '').localeCompare(a.lastMessage?.createdAt || a.updatedAt || ''));
  const withChat = new Set(convs.filter((c) => c.type === 'direct').map((c) => c.peerId));
  const people = otherUsers().filter((u) => !withChat.has(u.id));
  const selected = new Set(); // "c:<id>" ou "u:<id>"

  const form = document.createElement('form');
  form.className = 'forward-form';
  form.innerHTML = `
    <div class="quote"><strong>Mensagem</strong><span>${U.esc(snippetOf(m))}</span></div>
    <div class="search in-modal">${icons.search}<input class="picker-search" type="search" placeholder="Buscar conversa ou colaborador" autocomplete="off"></div>
    <ul class="people fwd-list"></ul>
    <p class="form-error"></p>
    <div class="modal-actions"><button type="button" class="btn ghost" data-close>Cancelar</button><button class="btn primary" type="submit">${icons.send}Enviar</button></div>`;
  const { close } = openModal('Encaminhar mensagem', form, { width: 480 });
  const list = form.querySelector('.fwd-list');
  const search = form.querySelector('.picker-search');
  const row = (key, name, sub, avatar) => `<li class="person" data-key="${key}">${avatar}
      <div class="member-info"><strong>${U.esc(name)}</strong><small>${U.esc(sub)}</small></div>
      <input type="checkbox" ${selected.has(key) ? 'checked' : ''} tabindex="-1"></li>`;
  const render = () => {
    const q = U.norm(search.value);
    const cs = convs.filter((c) => U.norm(convTitle(c)).includes(q));
    const ps = people.filter((u) => U.norm(`${u.name} ${u.department} ${u.extension || ''}`).includes(q));
    list.innerHTML =
      (cs.length ? '<li class="list-section">CONVERSAS</li>' : '') +
      cs.map((c) => row(`c:${c.id}`, convTitle(c), c.type === 'group' ? `Grupo • ${c.memberCount} participantes` : convPeer(c)?.department || '', convAvatar(c, 42))).join('') +
      (ps.length ? '<li class="list-section">OUTROS COLABORADORES</li>' : '') +
      ps.map((u) => row(`u:${u.id}`, u.name, u.department || u.email, avatarHtml({ name: u.name, color: u.color, size: 42 }))).join('') ||
      '<li class="list-empty">Nada encontrado.</li>';
  };
  list.addEventListener('click', (e) => {
    const li = e.target.closest('[data-key]');
    if (!li) return;
    const key = li.dataset.key;
    if (selected.has(key)) selected.delete(key);
    else if (selected.size >= 10) return toast('Você pode encaminhar para até 10 conversas por vez.');
    else selected.add(key);
    render();
  });
  search.addEventListener('input', render);
  render();

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const error = form.querySelector('.form-error');
    if (!selected.size) return (error.textContent = 'Escolha pelo menos uma conversa.');
    const button = form.querySelector('button[type=submit]');
    button.disabled = true;
    try {
      const ids = [];
      for (const key of selected) {
        const [kind, id] = key.split(':');
        if (kind === 'c') ids.push(Number(id));
        else {
          const conv = await api.post('/api/conversations/direct', { userId: Number(id) });
          state.convs.set(conv.id, { ...state.convs.get(conv.id), ...conv });
          ids.push(conv.id);
        }
      }
      await api.post(`/api/messages/${m.id}/forward`, { conversationIds: ids });
      close();
      toast(ids.length > 1 ? `Mensagem encaminhada para ${ids.length} conversas.` : 'Mensagem encaminhada.');
    } catch (err) {
      error.textContent = err.message;
    } finally {
      button.disabled = false;
    }
  });
}

/** Barra com as mensagens fixadas, logo abaixo do cabeçalho da conversa. */
function renderPinned() {
  const bar = $('#pinned-bar');
  const pins = state.pins.get(state.activeId) || [];
  if (!pins.length) return bar.classList.add('hidden');
  if (state.pinIndex >= pins.length) state.pinIndex = 0;
  const m = pins[state.pinIndex];
  bar.classList.remove('hidden');
  bar.innerHTML = `<div class="pin-dots">${pins.map((_, i) => `<i class="${i === state.pinIndex ? 'on' : ''}"></i>`).join('')}</div>
    ${icons.pin}<div class="pin-text"><strong>${U.esc(m.senderId === state.me.id ? 'Você' : m.senderName)}</strong><span>${U.esc(snippetOf(m))}</span></div>
    ${pins.length > 1 ? `<small>${state.pinIndex + 1} de ${pins.length}</small>` : ''}`;
  bar.onclick = () => {
    jumpToMessage(m.id);
    state.pinIndex = (state.pinIndex + 1) % pins.length; // o próximo clique mostra a próxima fixada
    renderPinned();
  };
}

/** Mensagens favoritas de todas as conversas. */
async function openStarred() {
  let list;
  try {
    list = await api.get('/api/starred');
  } catch (err) {
    return toast(err.message, 'error');
  }
  const root = document.createElement('div');
  root.style.display = 'contents';
  root.innerHTML = list.length
    ? `<ul class="starred-list">${list
        .map((m) => {
          const c = state.convs.get(m.conversationId);
          return `<li data-conv="${m.conversationId}" data-msg="${m.id}">
            <div class="starred-head"><strong>${U.esc(m.senderId === state.me.id ? 'Você' : m.senderName)}</strong>
              <span>${U.esc(c ? convTitle(c) : '')} • ${U.listTime(m.createdAt)}</span></div>
            <p>${U.esc(snippetOf(m))}</p></li>`;
        })
        .join('')}</ul>`
    : `<div class="empty-chat" style="margin:20px 0">${icons.star}<strong>Nenhuma mensagem favorita</strong><span>Abra o menu de uma mensagem e escolha "Favoritar".</span></div>`;
  const { close } = openModal('Mensagens favoritas', root, { width: 520 });
  root.addEventListener('click', (e) => {
    const li = e.target.closest('[data-msg]');
    if (!li) return;
    close();
    openAndJump(Number(li.dataset.conv), Number(li.dataset.msg));
  });
}

/** Abre a conversa e, quando as mensagens carregarem, rola até a mensagem. */
function openAndJump(conversationId, messageId) {
  navigate(conversationId);
  let tries = 0;
  const wait = () => {
    if (state.activeId === conversationId && state.messages.has(conversationId)) return jumpToMessage(messageId);
    if (tries++ < 50) setTimeout(wait, 100);
  };
  wait();
}

/** Clique longo (celular) e botão direito (computador) abrem o menu da mensagem. */
function bindMessageMenu(box) {
  let timer = null;
  let start = null;
  let lastPointer = 'mouse';
  const cancel = () => {
    clearTimeout(timer);
    timer = null;
  };
  box.addEventListener('pointerdown', (e) => {
    lastPointer = e.pointerType;
    if (e.pointerType !== 'touch') return;
    const el = e.target.closest('.msg');
    if (!el || e.target.closest('a, button')) return;
    start = { x: e.clientX, y: e.clientY };
    timer = setTimeout(() => {
      timer = null;
      navigator.vibrate?.(15);
      openMessageMenu(el);
    }, 480);
  });
  box.addEventListener('pointermove', (e) => {
    if (timer && start && Math.hypot(e.clientX - start.x, e.clientY - start.y) > 8) cancel();
  });
  box.addEventListener('pointerup', cancel);
  box.addEventListener('pointercancel', cancel);
  box.addEventListener('contextmenu', (e) => {
    const el = e.target.closest('.msg');
    if (!el || el.classList.contains('deleted')) return;
    if (e.target.closest('a') && lastPointer !== 'touch') return; // mantém o menu do navegador em links
    e.preventDefault();
    if (lastPointer !== 'touch') openMessageMenu(el, { x: e.clientX, y: e.clientY });
  });
}

function stopTyping() {
  clearTimeout(typingState.timer);
  if (typingState.active && socket) socket.emit('typing', { conversationId: typingState.conversationId, isTyping: false });
  typingState.active = false;
}

function onComposerInput() {
  autoGrow();
  const id = state.activeId;
  if (!id || !socket) return;
  if (!$('#composer-input').value.trim()) return stopTyping();
  if (!typingState.active || typingState.conversationId !== id) {
    stopTyping();
    typingState.active = true;
    typingState.conversationId = id;
    socket.emit('typing', { conversationId: id, isTyping: true });
  }
  clearTimeout(typingState.timer);
  typingState.timer = setTimeout(stopTyping, 3000);
}

/** Como no WhatsApp: com o campo vazio, mostra o microfone no lugar do enviar. */
function updateSendMode() {
  const empty = !$('#composer-input').value.trim();
  $('#send-btn').classList.toggle('hidden', empty);
  $('#mic-btn').classList.toggle('hidden', !empty);
}

function autoGrow() {
  updateSendMode();
  const input = $('#composer-input');
  input.style.height = 'auto';
  input.style.height = `${Math.min(input.scrollHeight + 2, 160)}px`;
}

/* ==========================================================================
 * Notificações
 * ======================================================================== */
/*
 * Som de notificação. Os navegadores só liberam áudio depois que a pessoa interage
 * com a página; por isso o áudio é "destravado" no primeiro clique/tecla — antes, ele
 * era criado só quando a mensagem chegava e acabava mudo.
 */
let audioCtx = null;
let lastSound = 0;

function unlockAudio() {
  try {
    audioCtx ||= new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') audioCtx.resume();
  } catch {
    /* áudio indisponível */
  }
}
['pointerdown', 'keydown', 'touchstart'].forEach((ev) => document.addEventListener(ev, unlockAudio, { passive: true }));

function playSound({ force = false } = {}) {
  if (!force && getPrefs().sound === false) return;
  const now = Date.now();
  if (!force && now - lastSound < 1500) return; // várias mensagens seguidas: um som só
  lastSound = now;
  try {
    unlockAudio();
    const t = audioCtx.currentTime + 0.01;
    // Três notas curtas e suaves (tipo "plim-plim")
    [
      [988, 0],
      [1319, 0.1],
      [1760, 0.2],
    ].forEach(([freq, at]) => {
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = 'triangle';
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, t + at);
      gain.gain.exponentialRampToValueAtTime(0.28, t + at + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + at + 0.32);
      osc.connect(gain).connect(audioCtx.destination);
      osc.start(t + at);
      osc.stop(t + at + 0.35);
    });
  } catch {
    /* áudio indisponível */
  }
}

function notify(m, c) {
  if (c.muted || m.senderId === state.me.id || m.type === 'system') return;
  const focused = document.visibilityState === 'visible' && document.hasFocus();
  if (focused && c.id === state.activeId) return; // usuário já está vendo a conversa
  // App em segundo plano: quem avisa é a notificação do celular (evita som duplicado)
  if (IN_APP && document.visibilityState !== 'visible') return;
  playSound();
  if (focused || !('Notification' in window) || Notification.permission !== 'granted') return;
  const title = c.type === 'group' ? `${m.senderName} • ${c.name}` : m.senderName;
  const body = isVoice(m.attachment) ? '🎤 Mensagem de voz' : m.type === 'file' ? `📎 ${m.attachment?.name || 'Arquivo'}` : m.body;
  try {
    const n = new Notification(title, { body: body.slice(0, 140), tag: `conv-${c.id}`, icon: '/img/icon.svg' });
    n.onclick = () => {
      window.focus();
      navigate(c.id);
      n.close();
    };
  } catch {
    /* alguns navegadores móveis não suportam o construtor */
  }
}

async function enableNotifications() {
  if (!('Notification' in window)) return toast('Este navegador não suporta notificações.', 'error');
  if (!window.isSecureContext) return toast('Notificações exigem acesso via HTTPS ou localhost.', 'error');
  const result = await Notification.requestPermission();
  toast(result === 'granted' ? 'Notificações ativadas.' : 'As notificações foram bloqueadas no navegador.');
}

/* ==========================================================================
 * Componentes: menu, modal, toast, confirmação
 * ======================================================================== */
let openMenuEl = null;
function closeMenu() {
  openMenuEl?.remove();
  openMenuEl = null;
}

function openMenu(anchor, items, { header = null, point = null, className = '' } = {}) {
  if (openMenuEl?.anchor === anchor && !point) return closeMenu();
  closeMenu();
  const menu = document.createElement('div');
  menu.className = `menu ${className}`;
  menu.anchor = anchor;
  if (header) menu.append(header);
  for (const item of items) {
    if (item === '-') {
      menu.insertAdjacentHTML('beforeend', '<div class="menu-sep"></div>');
    } else if (item.label && !item.action) {
      menu.insertAdjacentHTML('beforeend', `<div class="${item.empty ? 'menu-empty' : 'menu-label'}">${U.esc(item.label)}</div>`);
    } else {
      const btn = document.createElement('button');
      btn.className = `menu-item${item.danger ? ' danger' : ''}`;
      btn.innerHTML = `${item.iconHtml || (item.icon ? icons[item.icon] : '')}<span>${U.esc(item.text)}</span>${item.checked ? `<span class="check">${icons.check}</span>` : ''}${item.badge ? `<span class="badge">${item.badge}</span>` : ''}`;
      btn.addEventListener('click', () => {
        closeMenu();
        item.action();
      });
      menu.append(btn);
    }
  }
  document.body.append(menu);
  const r = point ? { left: point.x, right: point.x, top: point.y, bottom: point.y } : anchor.getBoundingClientRect();
  const left = Math.min(Math.max(8, point ? r.left : r.right - menu.offsetWidth), window.innerWidth - menu.offsetWidth - 8);
  let top = r.bottom + 6;
  if (top + menu.offsetHeight > window.innerHeight - 8) top = Math.max(8, r.top - menu.offsetHeight - 6);
  Object.assign(menu.style, { left: `${left}px`, top: `${top}px` });
  openMenuEl = menu;
}

document.addEventListener('click', (e) => {
  if (openMenuEl && !openMenuEl.contains(e.target) && !openMenuEl.anchor.contains(e.target)) closeMenu();
});

function openModal(title, content, { width } = {}) {
  closeMenu();
  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop';
  backdrop.innerHTML = `<div class="modal" role="dialog" aria-modal="true" ${width ? `style="max-width:${width}px"` : ''}>
    <header class="modal-head"><h2>${U.esc(title)}</h2><button class="icon-btn" data-close aria-label="Fechar">${icons.x}</button></header>
    <div class="modal-body"></div></div>`;
  const body = $('.modal-body', backdrop);
  if (typeof content === 'string') body.innerHTML = content;
  else body.append(content);

  const close = () => {
    backdrop.remove();
    document.removeEventListener('keydown', onKey);
  };
  const onKey = (e) => e.key === 'Escape' && close();
  document.addEventListener('keydown', onKey);
  backdrop.addEventListener('mousedown', (e) => e.target === backdrop && close());
  backdrop.addEventListener('click', (e) => e.target.closest('[data-close]') && close());
  document.body.append(backdrop);
  setTimeout(() => $('input:not([type=checkbox]), textarea', body)?.focus(), 30);
  return { body, close };
}

function confirmDialog(text, okText = 'Confirmar', danger = false) {
  return new Promise((resolve) => {
    let answered = false;
    const { body, close } = openModal(
      'Confirmação',
      `<p class="modal-text">${U.esc(text)}</p>
       <div class="modal-actions"><button class="btn ghost" data-close>Cancelar</button>
       <button class="btn ${danger ? 'danger' : 'primary'}" data-ok>${U.esc(okText)}</button></div>`,
      { width: 400 },
    );
    $('[data-ok]', body).addEventListener('click', () => {
      answered = true;
      close();
      resolve(true);
    });
    const observer = new MutationObserver(() => {
      if (!document.body.contains(body)) {
        observer.disconnect();
        if (!answered) resolve(false);
      }
    });
    observer.observe(document.body, { childList: true });
  });
}

function toast(message, type = 'info') {
  const node = document.createElement('div');
  node.className = `toast ${type}`;
  node.innerHTML = `${type === 'error' ? icons.alert : icons.info}<span>${U.esc(message)}</span>`;
  $('#toasts').append(node);
  setTimeout(() => node.remove(), 4000);
}

/* ==========================================================================
 * Modais de negócio
 * ======================================================================== */
function peopleListHtml(users, { selectable = false, selected = new Set() } = {}) {
  if (!users.length) return '<li class="list-empty">Nenhum colaborador encontrado.</li>';
  return users
    .map(
      (u) => `<li class="person" data-id="${u.id}">
        ${avatarHtml({ name: u.name, color: u.color, size: 42, online: u.online, status: u.status })}
        <div class="member-info"><strong>${U.esc(u.name)}</strong><small>${U.esc(personSub(u))}</small></div>
        ${selectable ? `<input type="checkbox" ${selected.has(u.id) ? 'checked' : ''} tabindex="-1" aria-label="Selecionar ${U.esc(u.name)}">` : ''}
      </li>`,
    )
    .join('');
}

const otherUsers = (exclude = new Set()) =>
  [...state.users.values()].filter((u) => u.active !== false && u.id !== state.me.id && !exclude.has(u.id)).sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));

const filterUsers = (users, q) => users.filter((u) => U.norm(`${u.name} ${u.department} ${u.email} ${u.extension || ''}`).includes(U.norm(q)));

/** Lista de seleção múltipla reutilizada em "novo grupo" e "adicionar participantes". */
function memberPicker(container, users) {
  const selected = new Set();
  const list = $('.people', container);
  const chips = $('.selected-chips', container);
  const search = $('.picker-search', container);
  const render = () => {
    list.innerHTML = peopleListHtml(filterUsers(users, search.value), { selectable: true, selected });
    chips.innerHTML = [...selected]
      .map((id) => `<button type="button" data-remove="${id}">${U.esc(U.firstName(state.users.get(id)?.name))}${icons.x}</button>`)
      .join('');
  };
  list.addEventListener('click', (e) => {
    const li = e.target.closest('.person');
    if (!li) return;
    const id = Number(li.dataset.id);
    if (selected.has(id)) selected.delete(id);
    else selected.add(id);
    render();
  });
  chips.addEventListener('click', (e) => {
    const b = e.target.closest('[data-remove]');
    if (!b) return;
    selected.delete(Number(b.dataset.remove));
    render();
  });
  search.addEventListener('input', render);
  render();
  return selected;
}

const pickerHtml = (placeholder) => `
  <div class="search in-modal">${icons.search}<input class="picker-search" type="search" placeholder="${placeholder}" autocomplete="off"></div>
  <div class="selected-chips"></div>
  <ul class="people"></ul>`;

function openNewChat(tab = 'direct') {
  const root = document.createElement('div');
  root.style.display = 'contents';
  root.innerHTML = `
    <div class="tabs"><button data-tab="direct">Conversa</button><button data-tab="group">Novo grupo</button></div>
    <div data-pane="direct" style="display:contents">
      <div class="search in-modal">${icons.search}<input class="direct-search" type="search" placeholder="Buscar colaborador por nome ou setor" autocomplete="off"></div>
      <ul class="people direct-list"></ul>
    </div>
    <form data-pane="group" class="group-form">
      <label>Nome do grupo<input name="name" maxlength="80" placeholder="Ex.: Expedição • Turno B" required></label>
      <label>Descrição (opcional)<input name="description" maxlength="300" placeholder="Sobre o que é este grupo?"></label>
      ${pickerHtml('Adicionar participantes')}
      <p class="form-error"></p>
      <div class="modal-actions"><button type="button" class="btn ghost" data-close>Cancelar</button><button class="btn primary" type="submit">Criar grupo</button></div>
    </form>`;
  const { close } = openModal('Nova conversa', root, { width: 480 });

  const setTab = (name) => {
    $$('[data-tab]', root).forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
    $$('[data-pane]', root).forEach((p) => (p.style.display = p.dataset.pane === name ? (name === 'direct' ? 'contents' : 'flex') : 'none'));
    $(name === 'direct' ? '.direct-search' : 'input[name=name]', root).focus();
  };
  $$('[data-tab]', root).forEach((b) => b.addEventListener('click', () => setTab(b.dataset.tab)));

  // Conversa direta
  const directList = $('.direct-list', root);
  const directSearch = $('.direct-search', root);
  const renderDirect = () => (directList.innerHTML = peopleListHtml(filterUsers(otherUsers(), directSearch.value)));
  directSearch.addEventListener('input', renderDirect);
  directList.addEventListener('click', async (e) => {
    const li = e.target.closest('.person');
    if (!li) return;
    try {
      const conv = await api.post('/api/conversations/direct', { userId: Number(li.dataset.id) });
      state.convs.set(conv.id, { ...state.convs.get(conv.id), ...conv });
      close();
      navigate(conv.id);
    } catch (err) {
      toast(err.message, 'error');
    }
  });
  renderDirect();

  // Grupo
  const form = $('.group-form', root);
  const selected = memberPicker(form, otherUsers());
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const error = $('.form-error', form);
    const button = $('button[type=submit]', form);
    error.textContent = '';
    button.disabled = true;
    try {
      const data = Object.fromEntries(new FormData(form));
      const conv = await api.post('/api/conversations/group', { name: data.name, description: data.description, memberIds: [...selected] });
      state.convs.set(conv.id, conv);
      close();
      navigate(conv.id);
      toast('Grupo criado com sucesso.');
    } catch (err) {
      error.textContent = err.message;
    } finally {
      button.disabled = false;
    }
  });

  setTab(tab);
}

function openProfileModal() {
  const me = state.me;
  const root = document.createElement('div');
  root.style.display = 'contents';
  root.innerHTML = `
    <form class="profile-form">
      <label>Nome completo<input name="name" maxlength="80" value="${U.esc(me.name)}" required></label>
      <label>Setor<input name="department" maxlength="60" value="${U.esc(me.department || '')}"></label>
      <label>Ramal<input name="extension" inputmode="numeric" maxlength="10" pattern="[0-9]*" value="${U.esc(me.extension || '')}" placeholder="Ex.: 2045"></label>
      <label>E-mail<input value="${U.esc(me.email)}" disabled></label>
      <p class="form-error"></p>
      <div class="modal-actions"><button class="btn primary" type="submit">Salvar perfil</button></div>
    </form>
    <div class="menu-sep"></div>
    <form class="password-form">
      <label>Senha atual<input name="current" type="password" autocomplete="current-password" required></label>
      <label>Nova senha<input name="next" type="password" autocomplete="new-password" minlength="6" required></label>
      <p class="form-error"></p>
      <div class="modal-actions"><button class="btn ghost" type="submit">Alterar senha</button></div>
    </form>`;
  const { close } = openModal('Meu perfil', root);

  $('.profile-form', root).addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.currentTarget;
    try {
      const { user } = await api.patch('/api/me', Object.fromEntries(new FormData(form)));
      onUserUpdated(user);
      close();
      toast('Perfil atualizado.');
    } catch (err) {
      $('.form-error', form).textContent = err.message;
    }
  });
  $('.password-form', root).addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.currentTarget;
    try {
      await api.post('/api/me/password', Object.fromEntries(new FormData(form)));
      form.reset();
      toast('Senha alterada com sucesso.');
    } catch (err) {
      $('.form-error', form).textContent = err.message;
    }
  });
}

function openEditGroup() {
  const c = state.convs.get(state.activeId);
  const { body, close } = openModal(
    'Editar grupo',
    `<form class="edit-group">
      <label>Nome do grupo<input name="name" maxlength="80" value="${U.esc(c.name)}" required></label>
      <label>Descrição<input name="description" maxlength="300" value="${U.esc(c.description || '')}"></label>
      <p class="form-error"></p>
      <div class="modal-actions"><button type="button" class="btn ghost" data-close>Cancelar</button><button class="btn primary" type="submit">Salvar</button></div>
    </form>`,
  );
  $('form', body).addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api.patch(`/api/conversations/${c.id}`, Object.fromEntries(new FormData(e.currentTarget)));
      close();
    } catch (err) {
      $('.form-error', body).textContent = err.message;
    }
  });
}

function openAddMembers() {
  const id = state.activeId;
  const current = new Set(state.details.get(id)?.members.keys() || []);
  const candidates = otherUsers(current);
  if (!candidates.length) return toast('Todos os colaboradores já participam deste grupo.');
  const form = document.createElement('form');
  form.style.display = 'contents';
  form.innerHTML = `${pickerHtml('Buscar colaborador')}<p class="form-error"></p>
    <div class="modal-actions"><button type="button" class="btn ghost" data-close>Cancelar</button><button class="btn primary" type="submit">Adicionar</button></div>`;
  const { close } = openModal('Adicionar participantes', form);
  const selected = memberPicker(form, candidates);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api.post(`/api/conversations/${id}/members`, { userIds: [...selected] });
      close();
    } catch (err) {
      $('.form-error', form).textContent = err.message;
    }
  });
}

/* ==========================================================================
 * Aparência: modo noturno e papel de parede
 * ======================================================================== */
function renderThemeButton() {
  const dark = isDark();
  const btn = $('#theme-btn');
  btn.innerHTML = dark ? icons.sun : icons.moon;
  btn.title = dark ? 'Modo claro' : 'Modo noturno';
}

function toggleTheme() {
  setPrefs({ theme: isDark() ? 'light' : 'dark' });
  renderThemeButton();
}

function openAppearance() {
  const root = document.createElement('div');
  root.style.display = 'contents';
  openModal('Aparência', root, { width: 520 });

  const render = () => {
    const prefs = getPrefs();
    const dark = isDark(prefs);
    const themes = [
      ['light', 'Claro', icons.sun],
      ['dark', 'Noturno', icons.moon],
      ['auto', 'Automático', icons.monitor],
    ];
    root.innerHTML = `
      <p class="field-title">Tema</p>
      <div class="seg">${themes.map(([id, label, ic]) => `<button type="button" data-theme-opt="${id}" class="${prefs.theme === id ? 'active' : ''}">${ic}${label}</button>`).join('')}</div>
      <p class="hint">"Automático" acompanha o modo claro/escuro do seu computador ou celular.</p>
      <p class="field-title">Papel de parede da conversa</p>
      <div class="wp-grid">${WALLPAPERS.map(
        (w) => `<button type="button" class="wp-opt ${prefs.wallpaper === w.id ? 'active' : ''}" data-wp="${w.id}"
          style="background-color:${wallpaperColor(w.id, dark)};background-image:${prefs.doodles ? doodleUrl(dark).replace(/"/g, "'") : 'none'}">${U.esc(w.name)}</button>`,
      ).join('')}</div>
      <label class="check-row"><input type="checkbox" data-doodles ${prefs.doodles ? 'checked' : ''}> Mostrar desenhos de copos e taças</label>
      <div class="modal-actions"><button class="btn primary" data-close>Pronto</button></div>`;
  };
  root.addEventListener('click', (e) => {
    const t = e.target.closest('[data-theme-opt]');
    const w = e.target.closest('[data-wp]');
    if (t) setPrefs({ theme: t.dataset.themeOpt });
    else if (w) setPrefs({ wallpaper: w.dataset.wp });
    else return;
    renderThemeButton();
    render();
  });
  root.addEventListener('change', (e) => {
    if (!e.target.matches('[data-doodles]')) return;
    setPrefs({ doodles: e.target.checked });
    render();
  });
  render();
}

function showAdmin() {
  openAdmin({ state, api, icons, U, openModal, openMenu, confirmDialog, toast, avatarHtml, startChat });
}

/** Abre (ou cria) a conversa individual com um colaborador. */
async function startChat(userId) {
  const conv = await api.post('/api/conversations/direct', { userId });
  state.convs.set(conv.id, { ...state.convs.get(conv.id), ...conv });
  navigate(conv.id);
}

function openHelp() {
  openModal(
    'Ajuda',
    `<ul class="shortcuts">
      <li><span>Enviar mensagem</span><kbd>Enter</kbd></li>
      <li><span>Quebrar linha</span><span><kbd>Shift</kbd> + <kbd>Enter</kbd></span></li>
      <li><span>Buscar conversas</span><span><kbd>Ctrl</kbd> + <kbd>K</kbd></span></li>
      <li><span>Fechar painéis</span><kbd>Esc</kbd></li>
      <li><span>Enviar arquivos</span><span>arraste para a conversa ou cole (<kbd>Ctrl</kbd> + <kbd>V</kbd>)</span></li>
    </ul>
    <p class="modal-text muted">✓ cinza: enviada • ✓✓ cinza: entregue • ✓✓ verde: lida por todos.</p>`,
    { width: 440 },
  );
}

/* ==========================================================================
 * Painel de informações da conversa
 * ======================================================================== */
async function openInfo() {
  const panel = $('#info-panel');
  panel.classList.remove('hidden');
  renderInfo();
  await loadDetail(state.activeId);
  renderInfo();
}

function renderInfo() {
  const panel = $('#info-panel');
  const c = state.convs.get(state.activeId);
  if (!c) return panel.classList.add('hidden');
  const members = [...(state.details.get(c.id)?.members.values() || [])];
  const isAdmin = c.myRole === 'admin';
  const peer = convPeer(c);

  let html = `<div class="info-head"><button class="icon-btn" data-act="close-info" aria-label="Fechar">${icons.x}</button>${c.type === 'group' ? 'Dados do grupo' : 'Dados do contato'}</div>
    <div class="info-hero">${convAvatar(c, 104)}<h3>${U.esc(convTitle(c))}</h3>
    <p>${c.type === 'group' ? `Grupo • ${c.memberCount} participantes` : U.esc(peer?.email || '')}</p></div>`;

  if (c.type === 'group') {
    html += `<div class="info-sec"><h4>Descrição ${isAdmin ? `<button class="link-btn" data-act="edit-group">${icons.edit}Editar</button>` : ''}</h4>
      <p>${c.description ? U.esc(c.description) : '<span class="muted">Sem descrição</span>'}</p></div>`;
  } else if (peer) {
    html += `<div class="info-sec">
      <div class="info-row">${icons.users}<div><span>${U.esc(peer.department || 'Setor não informado')}</span><small>Setor</small></div></div>
      <div class="info-row ${peer.extension ? 'clickable' : ''}" ${peer.extension ? 'data-act="copy-ext" title="Copiar o ramal"' : ''}>${icons.phone}<div><span>${peer.extension ? U.esc(peer.extension) : 'Ramal não informado'}</span><small>Ramal</small></div></div>
      <div class="info-row">${icons.info}<div><span>${peer.online ? `Online • ${STATUS[peer.status]?.label}` : U.esc(U.lastSeen(peer.lastSeen))}</span><small>Status</small></div></div></div>`;
  }

  html += `<div class="info-sec"><div class="toggle-row" data-act="mute"><span>${icons.bellOff}Silenciar notificações</span><span class="switch ${c.muted ? 'on' : ''}"></span></div></div>`;

  if (c.type === 'group') {
    html += `<div class="info-sec"><h4>${members.length || c.memberCount} participantes ${isAdmin ? `<button class="link-btn" data-act="add-members">${icons.userPlus}Adicionar</button>` : ''}</h4>
      ${members
        .map((m) => {
          const user = state.users.get(m.id) || m;
          const isMe = m.id === state.me.id;
          return `<div class="member">${avatarHtml({ name: m.name, color: m.color, size: 42, online: user.online, status: user.status })}
            <div class="member-info"><strong>${U.esc(isMe ? `${m.name} (você)` : m.name)}</strong><small>${U.esc(personSub(user.extension !== undefined ? user : m))}</small></div>
            ${m.memberRole === 'admin' ? '<span class="role-tag">Admin</span>' : ''}
            ${isAdmin && !isMe ? `<button class="icon-btn" data-act="remove" data-user="${m.id}" title="Remover do grupo">${icons.x}</button>` : ''}</div>`;
        })
        .join('')}</div>
      <div class="info-actions"><button class="btn danger block" data-act="leave">${icons.leave}Sair do grupo</button></div>`;
  }

  panel.innerHTML = html;
}

async function infoAction(act, target) {
  const c = state.convs.get(state.activeId);
  if (!c) return;
  try {
    if (act === 'close-info') $('#info-panel').classList.add('hidden');
    if (act === 'copy-ext') copyExtension(convPeer(c));
    if (act === 'edit-group') openEditGroup();
    if (act === 'add-members') openAddMembers();
    if (act === 'mute') {
      const updated = await api.patch(`/api/conversations/${c.id}/mute`, { muted: !c.muted });
      onConversationUpsert(updated);
      renderInfo();
    }
    if (act === 'remove') {
      const user = state.users.get(Number(target.dataset.user));
      if (await confirmDialog(`Remover ${user?.name || 'este participante'} do grupo?`, 'Remover', true)) {
        await api.del(`/api/conversations/${c.id}/members/${target.dataset.user}`);
      }
    }
    if (act === 'leave') leaveGroup(c);
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function leaveGroup(c) {
  if (!(await confirmDialog(`Deseja sair do grupo "${c.name}"?`, 'Sair do grupo', true))) return;
  try {
    await api.del(`/api/conversations/${c.id}/members/${state.me.id}`);
    onConversationRemoved({ id: c.id });
  } catch (err) {
    toast(err.message, 'error');
  }
}

/* ==========================================================================
 * Eventos da interface
 * ======================================================================== */
function bindApp() {
  // Emojis
  $('#emoji-panel').innerHTML = EMOJIS.map((e) => `<button type="button">${e}</button>`).join('');
  $('#emoji-panel').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    const input = $('#composer-input');
    const { selectionStart: s, selectionEnd: end, value } = input;
    input.value = value.slice(0, s) + b.textContent + value.slice(end);
    input.selectionStart = input.selectionEnd = s + b.textContent.length;
    input.focus();
    onComposerInput();
  });
  $('#emoji-btn').addEventListener('click', () => $('#emoji-panel').classList.toggle('hidden'));

  // Lista de conversas
  $('#conv-list').addEventListener('click', async (e) => {
    const item = e.target.closest('[data-conv], [data-user]');
    if (!item) return;
    if (item.dataset.conv) return navigate(Number(item.dataset.conv));
    try {
      const conv = await api.post('/api/conversations/direct', { userId: Number(item.dataset.user) });
      state.convs.set(conv.id, { ...state.convs.get(conv.id), ...conv });
      state.query = '';
      $('#conv-search').value = '';
      navigate(conv.id);
    } catch (err) {
      toast(err.message, 'error');
    }
  });
  $('#conv-search').addEventListener('input', (e) => {
    state.query = e.target.value;
    renderList();
  });
  $$('.filters .chip').forEach((chip) =>
    chip.addEventListener('click', () => {
      state.filter = chip.dataset.filter;
      $$('.filters .chip').forEach((c) => c.classList.toggle('active', c === chip));
      renderList();
    }),
  );

  $('#new-chat-btn').addEventListener('click', () => openNewChat());
  $('#empty-new-btn').addEventListener('click', () => openNewChat());
  $('#help-btn').addEventListener('click', openHelp);
  $('#theme-btn').addEventListener('click', toggleTheme);
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', renderThemeButton);

  // Perfil
  $('#profile-menu-btn').addEventListener('click', (e) => {
    const items = [
      { label: 'Meu status' },
      ...Object.entries(STATUS).map(([key, s]) => ({
        text: s.label,
        iconHtml: `<i class="status-dot ${key}" style="margin:0 5px"></i>`,
        checked: state.me.status === key,
        action: async () => {
          try {
            onUserUpdated((await api.patch('/api/me', { status: key })).user);
          } catch (err) {
            toast(err.message, 'error');
          }
        },
      })),
      '-',
      ...(state.me.role === 'admin' ? [{ text: 'Painel do administrador', icon: 'shield', action: showAdmin }] : []),
      { text: 'Editar perfil', icon: 'user', action: openProfileModal },
      { text: 'Mensagens favoritas', icon: 'star', action: openStarred },
      { text: 'Lista de ramais', icon: 'phone', action: openExtensions },
      ...(state.app?.available && !IN_APP ? [{ text: 'Baixar app para celular', icon: 'smartphone', action: openAppDownload }] : []),
      { text: 'Aparência', icon: 'palette', action: openAppearance },
      { text: 'Nova conversa', icon: 'chat', action: () => openNewChat() },
      { text: 'Novo grupo', icon: 'users', action: () => openNewChat('group') },
      { text: 'Ajuda e atalhos', icon: 'info', action: openHelp },
      '-',
      {
        text: 'Sair',
        icon: 'logout',
        danger: true,
        action: logout,
      },
    ];
    openMenu(e.currentTarget, items);
  });

  // Sino de notificações
  $('#bell-btn').addEventListener('click', (e) => {
    const unread = [...state.convs.values()].filter((c) => c.unread > 0);
    const items = [{ label: 'Mensagens não lidas' }];
    if (!unread.length) items.push({ label: 'Nenhuma mensagem nova', empty: true });
    unread.forEach((c) => items.push({ text: convTitle(c), icon: c.type === 'group' ? 'users' : 'user', badge: c.unread, action: () => navigate(c.id) }));
    items.push('-');
    const perm = 'Notification' in window ? Notification.permission : 'unsupported';
    if (perm === 'granted') items.push({ label: 'Notificações da área de trabalho ativas' });
    else items.push({ text: 'Ativar notificações da área de trabalho', icon: 'bell', action: enableNotifications });
    const soundOn = getPrefs().sound !== false;
    items.push({
      text: 'Som das notificações',
      icon: soundOn ? 'bell' : 'bellOff',
      checked: soundOn,
      action: () => {
        setPrefs({ sound: !soundOn });
        if (!soundOn) playSound({ force: true }); // amostra do som ao ligar
        toast(soundOn ? 'Som das notificações desligado.' : 'Som das notificações ligado.');
      },
    });
    items.push({ text: 'Testar o som', icon: 'bell', action: () => playSound({ force: true }) });
    openMenu(e.currentTarget, items);
  });

  // Cabeçalho da conversa
  $('#back-btn').addEventListener('click', () => (location.hash = ''));
  $('#chat-title').addEventListener('click', openInfo);
  $('#msg-search-btn').addEventListener('click', () => {
    const bar = $('#msg-search');
    bar.classList.toggle('hidden');
    if (!bar.classList.contains('hidden')) $('#msg-search-input').focus();
    else closeMsgSearch();
  });
  $('#msg-search-input').addEventListener('input', (e) => {
    state.msgQuery = e.target.value.trim();
    renderMessages({ toBottom: true });
  });
  $('#msg-search-close').addEventListener('click', closeMsgSearch);

  $('#ext-btn').addEventListener('click', () => {
    const peer = convPeer(state.convs.get(state.activeId));
    if (peer?.extension) copyExtension(peer);
  });

  // Mensagens de voz
  $('#mic-btn').addEventListener('click', startRecording);
  $('#rec-send').addEventListener('click', () => stopRecording(true));
  $('#rec-cancel').addEventListener('click', () => stopRecording(false));

  $('#chat-menu-btn').addEventListener('click', (e) => {
    const c = state.convs.get(state.activeId);
    if (!c) return;
    const items = [
      { text: c.type === 'group' ? 'Dados do grupo' : 'Dados do contato', icon: 'info', action: openInfo },
      { text: 'Buscar mensagens', icon: 'search', action: () => $('#msg-search-btn').click() },
      {
        text: c.muted ? 'Reativar notificações' : 'Silenciar notificações',
        icon: c.muted ? 'bell' : 'bellOff',
        action: async () => {
          try {
            onConversationUpsert(await api.patch(`/api/conversations/${c.id}/mute`, { muted: !c.muted }));
          } catch (err) {
            toast(err.message, 'error');
          }
        },
      },
    ];
    if (c.type === 'group') {
      if (c.myRole === 'admin') items.push({ text: 'Adicionar participantes', icon: 'userPlus', action: () => loadDetail(c.id).then(openAddMembers) });
      items.push('-', { text: 'Sair do grupo', icon: 'leave', danger: true, action: () => leaveGroup(c) });
    }
    openMenu(e.currentTarget, items);
  });

  $('#info-panel').addEventListener('click', (e) => {
    const target = e.target.closest('[data-act]');
    if (target) infoAction(target.dataset.act, target);
  });

  // Mensagens
  const box = $('#messages');
  box.addEventListener('input', (e) => {
    if (e.target.matches('.voice-seek')) seekVoice(e.target.closest('.voice'), Number(e.target.value));
  });
  box.addEventListener('scroll', () => {
    box.atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 140;
    loadOlder();
  });
  box.addEventListener('click', (e) => {
    const vp = e.target.closest('[data-voice-play]');
    if (vp) return toggleVoice(vp.closest('.voice'));
    const vs = e.target.closest('[data-voice-speed]');
    if (vs) return cycleVoiceSpeed();
    const view = e.target.closest('[data-view]');
    if (view) {
      e.preventDefault();
      return openViewer(view.closest('.msg').dataset.id);
    }
    const menuBtn = e.target.closest('[data-menu]');
    if (menuBtn) return openMessageMenu(menuBtn.closest('.msg'));
    const rx = e.target.closest('[data-react]');
    if (rx) {
      const m = findMessage(Number(rx.closest('.msg').dataset.id));
      if (m) react(m, rx.classList.contains('mine') ? '' : rx.dataset.react);
      return;
    }
    const replyBtn = e.target.closest('[data-reply]');
    if (replyBtn) return startReply(Number(replyBtn.closest('.msg').dataset.id));
    const jump = e.target.closest('[data-jump]');
    if (jump) return jumpToMessage(Number(jump.dataset.jump));
    const failed = e.target.closest('.msg.failed');
    if (failed) retry(failed.dataset.id);
  });
  bindSwipeToReply(box);
  bindMessageMenu(box);
  $('#reply-cancel').addEventListener('click', () => {
    cancelReply();
    $('#composer-input').focus();
  });

  // Composer
  const input = $('#composer-input');
  input.addEventListener('input', onComposerInput);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !U.isMobile()) {
      e.preventDefault();
      sendText();
    }
  });
  input.addEventListener('paste', (e) => {
    const files = [...(e.clipboardData?.files || [])];
    if (files.length) {
      e.preventDefault();
      uploadFiles(files);
    }
  });
  $('#send-btn').addEventListener('click', () => {
    sendText();
    if (!U.isMobile()) input.focus();
  });
  $('#attach-btn').addEventListener('click', () => $('#file-input').click());
  $('#file-input').addEventListener('change', (e) => {
    uploadFiles([...e.target.files]);
    e.target.value = '';
  });

  // Arrastar e soltar
  const chat = $('#chat-active');
  let dragDepth = 0;
  const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
  chat.addEventListener('dragenter', (e) => {
    if (!hasFiles(e)) return;
    dragDepth++;
    $('#drop-overlay').classList.remove('hidden');
  });
  chat.addEventListener('dragleave', () => {
    if (--dragDepth <= 0) {
      dragDepth = 0;
      $('#drop-overlay').classList.add('hidden');
    }
  });
  chat.addEventListener('dragover', (e) => hasFiles(e) && e.preventDefault());
  chat.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepth = 0;
    $('#drop-overlay').classList.add('hidden');
    uploadFiles([...e.dataTransfer.files]);
  });

  // Teclado global
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k' && state.me) {
      e.preventDefault();
      if (U.isMobile() && state.activeId) location.hash = '';
      $('#conv-search').focus();
    }
    if (e.key === 'Escape' && !document.querySelector('.modal-backdrop')) {
      if (openMenuEl) return closeMenu();
      if (state.reply) return cancelReply();
      if (!$('#emoji-panel').classList.contains('hidden')) return $('#emoji-panel').classList.add('hidden');
      if (!$('#info-panel').classList.contains('hidden')) return $('#info-panel').classList.add('hidden');
      if (!$('#msg-search').classList.contains('hidden')) return closeMsgSearch();
    }
  });
  document.addEventListener('click', (e) => {
    const panel = $('#emoji-panel');
    if (!panel.classList.contains('hidden') && !panel.contains(e.target) && !e.target.closest('#emoji-btn')) panel.classList.add('hidden');
  });

  document.addEventListener('visibilitychange', markRead);
  window.addEventListener('focus', markRead);

  // Atualiza horários relativos ("visto por último", "Ontem") a cada minuto
  setInterval(() => {
    if (!state.me) return;
    renderList();
    renderHeader();
  }, 60000);
}

function closeMsgSearch() {
  $('#msg-search').classList.add('hidden');
  $('#msg-search-input').value = '';
  if (state.msgQuery) {
    state.msgQuery = '';
    renderMessages({ toBottom: true });
  }
}

async function loadOlder({ force = false } = {}) {
  const id = state.activeId;
  const box = $('#messages');
  if (!id || state.loadingMore || !state.hasMore.get(id) || state.msgQuery || (!force && box.scrollTop > 120)) return;
  const list = state.messages.get(id);
  const first = list.find((m) => typeof m.id === 'number');
  if (!first) return;
  state.loadingMore = true;
  try {
    const { messages, hasMore } = await api.get(`/api/conversations/${id}/messages?before=${first.id}`);
    if (state.activeId !== id) return;
    list.unshift(...messages);
    state.hasMore.set(id, hasMore);
  } catch (err) {
    toast(err.message, 'error');
  } finally {
    state.loadingMore = false;
  }
  if (state.activeId === id) renderMessages({ prepend: true });
}
