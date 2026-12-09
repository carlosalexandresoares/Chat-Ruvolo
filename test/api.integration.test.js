/**
 * Testes de integração da API e do tempo real.
 *
 * Rodam contra um servidor em execução com banco de TESTE recém-criado e SEED_DEMO=true:
 *   RUVOLO_TEST_URL=http://localhost:3999 npm test
 * Nunca aponte para o servidor de produção: os testes criam grupos, mensagens e contas.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { io } from 'socket.io-client';

const BASE = process.env.RUVOLO_TEST_URL;
const skip = BASE ? false : 'defina RUVOLO_TEST_URL para rodar os testes de integração';

async function login(email, password = 'ruvolo123') {
  const res = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  return { status: res.status, cookie: res.headers.get('set-cookie')?.split(';')[0] };
}

const client = (cookie) => async (method, path, body, raw = false) => {
  const res = await fetch(BASE + path, {
    method,
    headers: { Cookie: cookie, ...(body && !raw ? { 'Content-Type': 'application/json' } : {}) },
    body: raw ? body : body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  return { status: res.status, data, headers: res.headers };
};

const connect = (cookie) =>
  new Promise((resolve, reject) => {
    const s = io(BASE, { extraHeaders: { Cookie: cookie }, transports: ['websocket'] });
    s.on('connect', () => resolve(s));
    s.on('connect_error', reject);
  });

const waitFor = (socket, event, pred = () => true, ms = 4000) =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`tempo esgotado aguardando ${event}`)), ms);
    const handler = (data) => {
      if (!pred(data)) return;
      clearTimeout(timer);
      socket.off(event, handler);
      resolve(data);
    };
    socket.on(event, handler);
  });

test('fluxo completo do chat', { skip }, async (t) => {
  assert.equal((await login('alex@ruvolo.com', 'errada')).status, 401);
  assert.equal((await fetch(`${BASE}/api/conversations`)).status, 401);
  assert.deepEqual(await (await fetch(`${BASE}/readyz`)).json(), { status: 'ready' });

  const A = client((await login('alex@ruvolo.com')).cookie);
  const marina = await login('marina@ruvolo.com');
  const M = client(marina.cookie);
  const R = client((await login('roberto@ruvolo.com')).cookie);
  const alexCookie = (await login('alex@ruvolo.com')).cookie;
  const users = (await A('GET', '/api/users')).data;
  const id = (name) => users.find((u) => u.name.startsWith(name)).id;
  const com = (await A('GET', '/api/conversations')).data.find((c) => c.name === 'Equipe Comercial');

  await t.test('permissões de conversa e arquivos', async () => {
    const { messages } = (await A('GET', `/api/conversations/${com.id}/messages`)).data;
    const pdf = messages.find((m) => m.attachment);
    const download = await A('GET', pdf.attachment.url);
    assert.equal(download.status, 200);
    assert.equal(download.headers.get('content-type'), 'application/pdf');
    assert.equal((await R('GET', pdf.attachment.url)).status, 404);
    assert.equal((await R('GET', `/api/conversations/${com.id}/messages`)).status, 404);
  });

  const sA = await connect(alexCookie);
  const sM = await connect(marina.cookie);
  t.after(() => {
    sA.close();
    sM.close();
  });

  await t.test('mensagem, digitando e confirmação de leitura em tempo real', async () => {
    const typing = waitFor(sM, 'typing', (d) => d.conversationId === com.id && d.isTyping);
    sA.emit('typing', { conversationId: com.id, isTyping: true });
    await typing;

    const incoming = waitFor(sM, 'message:new', (d) => d.message.body === 'Teste com emoji 👍');
    const sent = await A('POST', `/api/conversations/${com.id}/messages`, { body: 'Teste com emoji 👍', clientId: 'c1' });
    assert.equal(sent.status, 201);
    const { message, clientId } = await incoming;
    assert.equal(clientId, 'c1');

    const receipt = waitFor(sA, 'receipt', (d) => d.conversationId === com.id && d.lastReadId === message.id);
    sM.emit('read', { conversationId: com.id, messageId: message.id });
    await receipt;
    assert.equal((await A('POST', `/api/conversations/${com.id}/messages`, { body: '   ' })).status, 400);
  });

  await t.test('upload com nome acentuado', async () => {
    const form = new FormData();
    form.append('file', new Blob(['conteúdo'], { type: 'text/plain' }), 'relatório.txt');
    const up = await A('POST', `/api/conversations/${com.id}/attachments`, form, true);
    assert.equal(up.status, 201);
    assert.equal(up.data.attachment.name, 'relatório.txt');
    const dl = await M('GET', up.data.attachment.url);
    assert.equal(dl.data, 'conteúdo');
    assert.match(dl.headers.get('content-disposition'), /^attachment/);
  });

  await t.test('gestão de grupos', async () => {
    const created = waitFor(sM, 'conversation:upsert', (d) => d?.name === 'Grupo de Teste');
    const g = await A('POST', '/api/conversations/group', { name: 'Grupo de Teste', memberIds: [id('Marina')] });
    assert.equal(g.status, 201);
    assert.equal(g.data.myRole, 'admin');
    await created;
    assert.equal((await M('POST', `/api/conversations/${g.data.id}/members`, { userIds: [id('Roberto')] })).status, 403);
    assert.equal((await A('POST', `/api/conversations/${g.data.id}/members`, { userIds: [id('Roberto')] })).data.members.length, 3);
    const removed = waitFor(sM, 'conversation:removed', (d) => d.id === g.data.id);
    assert.equal((await M('DELETE', `/api/conversations/${g.data.id}/members/${id('Marina')}`)).status, 200);
    await removed;
    assert.equal((await M('GET', `/api/conversations/${g.data.id}`)).status, 404);
  });

  await t.test('conversa direta não duplica', async () => {
    const a = await R('POST', '/api/conversations/direct', { userId: id('Marina') });
    const b = await M('POST', '/api/conversations/direct', { userId: id('Roberto') });
    assert.equal(a.data.id, b.data.id);
  });

  await t.test('status propagado em tempo real', async () => {
    const presence = waitFor(sM, 'presence', (p) => p.userId === id('Alex') && p.status === 'busy');
    await A('PATCH', '/api/me', { status: 'busy' });
    await presence;
    await A('PATCH', '/api/me', { status: 'available' });
  });
});
