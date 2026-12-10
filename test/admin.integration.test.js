/**
 * Testes de integração do painel do administrador e das respostas a mensagens.
 * Mesmas regras de api.integration.test.js: rode contra um servidor de TESTE com SEED_DEMO=true:
 *   RUVOLO_TEST_URL=http://localhost:3999 npm test
 */
import test from 'node:test';
import assert from 'node:assert/strict';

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

const client = (cookie) => async (method, path, body) => {
  const res = await fetch(BASE + path, {
    method,
    headers: { Cookie: cookie, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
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

test('painel do administrador e respostas', { skip }, async (t) => {
  const admin = client((await login('alex@ruvolo.com')).cookie); // admin na demonstração
  const member = client((await login('marina@ruvolo.com')).cookie);
  const email = `novo.${Date.now()}@ruvolo.com`;
  let created;

  await t.test('cadastro público não existe mais', async () => {
    const res = await fetch(`${BASE}/api/auth/register`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    assert.notEqual(res.status, 201);
  });

  await t.test('membro comum não acessa o painel', async () => {
    assert.equal((await member('GET', '/api/admin/users')).status, 403);
  });

  await t.test('admin cria conta com senha gerada e a pessoa consegue entrar', async () => {
    const res = await admin('POST', '/api/admin/users', { name: 'Pessoa Nova', email, department: 'Teste' });
    assert.equal(res.status, 201);
    assert.ok(res.data.password?.length >= 6);
    created = res.data.user;
    assert.equal((await login(email, res.data.password)).status, 200);
    assert.equal((await admin('POST', '/api/admin/users', { name: 'Dup', email })).status, 409);
  });

  await t.test('admin edita dados e lista mostra estatísticas', async () => {
    const res = await admin('PATCH', `/api/admin/users/${created.id}`, { name: 'Pessoa Editada', department: 'Qualidade', role: 'admin' });
    assert.equal(res.status, 200);
    assert.equal(res.data.name, 'Pessoa Editada');
    assert.equal(res.data.role, 'admin');
    const list = await admin('GET', '/api/admin/users');
    assert.ok(list.data.some((u) => u.id === created.id && typeof u.messageCount === 'number'));
  });

  await t.test('admin não pode tirar o próprio acesso', async () => {
    const me = (await admin('GET', '/api/auth/me')).data.user;
    assert.equal((await admin('PATCH', `/api/admin/users/${me.id}`, { active: false })).status, 400);
    assert.equal((await admin('DELETE', `/api/admin/users/${me.id}`)).status, 400);
  });

  await t.test('redefinir senha encerra a sessão antiga', async () => {
    const old = await login(email, (await admin('POST', `/api/admin/users/${created.id}/password`, { password: 'senha-um' })).data.password || 'senha-um');
    assert.equal(old.status, 200);
    const session = client(old.cookie);
    assert.equal((await session('GET', '/api/auth/me')).status, 200);
    await admin('POST', `/api/admin/users/${created.id}/password`, { password: 'senha-dois' });
    assert.equal((await session('GET', '/api/auth/me')).status, 401);
    assert.equal((await login(email, 'senha-dois')).status, 200);
  });

  await t.test('desativar bloqueia o login; reativar libera', async () => {
    assert.equal((await admin('PATCH', `/api/admin/users/${created.id}`, { active: false })).status, 200);
    assert.equal((await login(email, 'senha-dois')).status, 401);
    await admin('PATCH', `/api/admin/users/${created.id}`, { active: true });
    assert.equal((await login(email, 'senha-dois')).status, 200);
  });

  await t.test('responder mensagem guarda a citação', async () => {
    const other = (await member('GET', '/api/users')).data.find((u) => u.email === 'alex@ruvolo.com');
    const conv = (await member('POST', '/api/conversations/direct', { userId: other.id })).data;
    const original = (await member('POST', `/api/conversations/${conv.id}/messages`, { body: 'Pergunta original' })).data;
    const reply = await admin('POST', `/api/conversations/${conv.id}/messages`, { body: 'Resposta', replyToId: original.id });
    assert.equal(reply.status, 201);
    assert.equal(reply.data.replyTo.id, original.id);
    assert.equal(reply.data.replyTo.body, 'Pergunta original');
    // id de outra conversa (ou inexistente) é ignorado
    const bogus = await admin('POST', `/api/conversations/${conv.id}/messages`, { body: 'x', replyToId: 999999 });
    assert.equal(bogus.data.replyTo, null);
    const list = await member('GET', `/api/conversations/${conv.id}/messages`);
    assert.equal(list.data.messages.find((m) => m.id === reply.data.id).replyTo.senderId, original.senderId);
  });

  await t.test('exportação em txt, csv e json', async () => {
    const marina = (await admin('GET', '/api/admin/users')).data.find((u) => u.email === 'marina@ruvolo.com');
    const convs = await admin('GET', `/api/admin/users/${marina.id}/conversations`);
    assert.ok(convs.data.length > 0);
    const txt = await admin('GET', `/api/admin/users/${marina.id}/export?format=txt`);
    assert.equal(txt.status, 200);
    assert.match(txt.headers.get('content-disposition'), /attachment; filename="conversas-.*\.txt"/);
    assert.match(txt.data, /Pergunta original/);
    assert.match(txt.data, /em resposta a/);
    const csv = await admin('GET', `/api/admin/users/${marina.id}/export?format=csv&conversations=${convs.data[0].id}`);
    // o fetch remove o BOM ao decodificar o texto
    assert.ok(csv.data.replace(/^﻿/, '').startsWith('"Conversa";"Tipo"'));
    const json = await admin('GET', `/api/admin/users/${marina.id}/export?format=json&from=2000-01-01&to=2000-01-02`);
    assert.ok(json.data.conversations.every((c) => c.messages.length === 0));
    assert.equal((await member('GET', `/api/admin/users/${marina.id}/export`)).status, 403);
  });

  await t.test('excluir conta', async () => {
    assert.equal((await admin('DELETE', `/api/admin/users/${created.id}`)).status, 200);
    assert.equal((await login(email, 'senha-dois')).status, 401);
  });
});
