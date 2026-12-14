/**
 * Testes de integração do painel do administrador e das respostas a mensagens.
 * Mesmas regras de api.integration.test.js: rode contra um servidor de TESTE com SEED_DEMO=true:
 *   RUVOLO_TEST_URL=http://localhost:3999 npm test
 * (com muitos testes, suba o servidor de teste com LOGIN_RATE_LIMIT=200)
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

test('ações de mensagem: reagir, fixar, favoritar, encaminhar, apagar, denunciar', { skip }, async (t) => {
  const alex = client((await login('alex@ruvolo.com')).cookie);
  const marina = client((await login('marina@ruvolo.com')).cookie);
  const users = (await marina('GET', '/api/users')).data;
  const alexId = users.find((u) => u.email === 'alex@ruvolo.com').id;
  const conv = (await marina('POST', '/api/conversations/direct', { userId: alexId })).data;
  const msg = (await marina('POST', `/api/conversations/${conv.id}/messages`, { body: 'Mensagem para ações' })).data;

  await t.test('reagir, trocar e remover reação', async () => {
    let r = await alex('PUT', `/api/messages/${msg.id}/reaction`, { emoji: '👍' });
    assert.equal(r.status, 200);
    assert.deepEqual(r.data.reactions, [{ emoji: '👍', userIds: [alexId] }]);
    r = await alex('PUT', `/api/messages/${msg.id}/reaction`, { emoji: '❤️' });
    assert.equal(r.data.reactions[0].emoji, '❤️');
    assert.equal((await alex('PUT', `/api/messages/${msg.id}/reaction`, { emoji: 'texto' })).status, 400);
    r = await alex('PUT', `/api/messages/${msg.id}/reaction`, { emoji: '' });
    assert.equal(r.data.reactions.length, 0);
  });

  await t.test('fixar aparece no detalhe e limita a 3', async () => {
    const extra = [];
    for (let i = 0; i < 3; i++) extra.push((await marina('POST', `/api/conversations/${conv.id}/messages`, { body: `fixa ${i}` })).data);
    let pins = (await alex('PUT', `/api/messages/${msg.id}/pin`, { pinned: true })).data;
    assert.equal(pins[0].id, msg.id);
    for (const m of extra) pins = (await alex('PUT', `/api/messages/${m.id}/pin`, { pinned: true })).data;
    assert.equal(pins.length, 3);
    assert.ok(!pins.some((p) => p.id === msg.id), 'a mais antiga foi desafixada');
    const detail = (await marina('GET', `/api/conversations/${conv.id}`)).data;
    assert.equal(detail.pinned.length, 3);
  });

  await t.test('favoritar é individual', async () => {
    await alex('PUT', `/api/messages/${msg.id}/star`, { starred: true });
    assert.ok((await alex('GET', '/api/starred')).data.some((m) => m.id === msg.id));
    assert.ok(!(await marina('GET', '/api/starred')).data.some((m) => m.id === msg.id));
  });

  await t.test('encaminhar marca como encaminhada e só para conversas próprias', async () => {
    const group = (await alex('GET', '/api/conversations')).data.find((c) => c.type === 'group');
    const sent = await alex('POST', `/api/messages/${msg.id}/forward`, { conversationIds: [group.id] });
    assert.equal(sent.status, 201);
    assert.equal(sent.data[0].forwarded, true);
    assert.equal(sent.data[0].body, 'Mensagem para ações');
    assert.equal((await alex('POST', `/api/messages/${msg.id}/forward`, { conversationIds: [999999] })).status, 404);
  });

  await t.test('denunciar chega ao administrador', async () => {
    assert.equal((await alex('POST', `/api/messages/${msg.id}/report`, { reason: 'x' })).status, 400);
    assert.equal((await marina('POST', `/api/messages/${msg.id}/report`, { reason: 'própria' })).status, 400);
    assert.equal((await alex('POST', `/api/messages/${msg.id}/report`, { reason: 'Spam ou propaganda' })).status, 201);
    const reports = (await alex('GET', '/api/admin/reports')).data;
    const report = reports.find((r) => r.messageId === msg.id && !r.resolvedAt);
    assert.equal(report.snapshot, 'Mensagem para ações');
    assert.ok((await alex('GET', '/api/admin/reports/count')).data.open >= 1);
    assert.equal((await marina('GET', '/api/admin/reports')).status, 403);
    const after = (await alex('POST', `/api/admin/reports/${report.id}/resolve`, { action: 'delete' })).data;
    assert.equal(after.find((r) => r.id === report.id).resolution, 'deleted');
    const list = (await marina('GET', `/api/conversations/${conv.id}/messages`)).data.messages;
    assert.equal(list.find((m) => m.id === msg.id).deleted, true);
  });

  await t.test('apagar só a própria mensagem', async () => {
    const own = (await marina('POST', `/api/conversations/${conv.id}/messages`, { body: 'vou apagar' })).data;
    const other = client((await login('felipe@ruvolo.com')).cookie);
    assert.equal((await other('DELETE', `/api/messages/${own.id}`)).status, 404); // nem participa da conversa
    const r = await marina('DELETE', `/api/messages/${own.id}`);
    assert.equal(r.status, 200);
    assert.equal(r.data.deleted, true);
    assert.equal(r.data.body, '');
    assert.equal((await alex('PUT', `/api/messages/${own.id}/reaction`, { emoji: '👍' })).status, 400);
  });
});

test('ramal único e mensagens de voz', { skip }, async (t) => {
  const alexLogin = await login('alex@ruvolo.com');
  const marinaLogin = await login('marina@ruvolo.com');
  const alex = client(alexLogin.cookie);
  const marina = client(marinaLogin.cookie);
  const users = (await alex('GET', '/api/users')).data;
  const felipe = users.find((u) => u.email === 'felipe@ruvolo.com');
  const ext = String(Date.now()).slice(-7);

  await t.test('admin define o ramal; o ramal aparece para todos', async () => {
    const r = await alex('PATCH', `/api/admin/users/${felipe.id}`, { extension: ` ${ext} ` });
    assert.equal(r.status, 200);
    assert.equal(r.data.extension, ext);
    const seen = (await marina('GET', '/api/users')).data.find((u) => u.id === felipe.id);
    assert.equal(seen.extension, ext);
  });

  await t.test('o ramal é único e só aceita números', async () => {
    const dup = await marina('PATCH', '/api/me', { extension: ext });
    assert.equal(dup.status, 409);
    assert.match(dup.data.error, /Felipe/);
    assert.equal((await alex('POST', '/api/admin/users', { name: 'Outro', email: `o.${Date.now()}@ruvolo.com`, extension: ext })).status, 409);
    assert.equal((await marina('PATCH', '/api/me', { extension: '12a' })).status, 400);
  });

  await t.test('a própria pessoa troca e remove o seu ramal', async () => {
    const mine = String(Number(ext) + 1);
    assert.equal((await marina('PATCH', '/api/me', { extension: mine })).data.user.extension, mine);
    assert.equal((await marina('PATCH', '/api/me', { extension: '' })).data.user.extension, '');
    // Remover o ramal libera o número para outra pessoa
    assert.equal((await alex('PATCH', `/api/admin/users/${felipe.id}`, { extension: '' })).data.extension, '');
    assert.equal((await marina('PATCH', '/api/me', { extension: ext })).data.user.extension, ext);
    await marina('PATCH', '/api/me', { extension: '' });
  });

  await t.test('mensagem de voz guarda a duração e toca no navegador', async () => {
    const conv = (await marina('POST', '/api/conversations/direct', { userId: felipe.id })).data;
    const fd = new FormData();
    fd.append('duration', '7.4');
    fd.append('file', new Blob([Buffer.from('1a45dfa3', 'hex'), Buffer.alloc(200)], { type: 'audio/webm;codecs=opus' }), 'Áudio.webm');
    const res = await fetch(`${BASE}/api/conversations/${conv.id}/attachments`, { method: 'POST', headers: { Cookie: marinaLogin.cookie }, body: fd });
    assert.equal(res.status, 201);
    const msg = await res.json();
    assert.equal(msg.attachment.mime, 'audio/webm');
    assert.equal(msg.attachment.duration, 7);
    const file = await fetch(BASE + msg.attachment.url, { headers: { Cookie: marinaLogin.cookie } });
    assert.equal(file.headers.get('content-type'), 'audio/webm');
    assert.match(file.headers.get('content-disposition'), /^inline/);
  });

  await t.test('videochamada foi removida', async () => {
    const conv = (await marina('POST', '/api/conversations/direct', { userId: felipe.id })).data;
    assert.equal((await marina('POST', `/api/conversations/${conv.id}/call`)).status, 404);
    assert.equal('videoCall' in (await marina('GET', '/api/auth/me')).data.config, false);
  });
});

test('aplicativo para celular: liberar e escolher quem pode baixar', { skip }, async (t) => {
  const alexLogin = await login('alex@ruvolo.com');
  const marinaLogin = await login('marina@ruvolo.com');
  const felipeLogin = await login('felipe@ruvolo.com');
  const alex = client(alexLogin.cookie);
  const marina = client(marinaLogin.cookie);
  const felipe = client(felipeLogin.cookie);
  const marinaId = (await marina('GET', '/api/auth/me')).data.user.id;
  const inApp = (cookie, path) => fetch(BASE + path, { headers: { Cookie: cookie, 'User-Agent': 'Mozilla/5.0 (Linux; Android 14) RuvoloApp/1.0' } });
  // "APK" de teste: ZIP com AndroidManifest.xml
  const apk = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from('AndroidManifest.xml'), Buffer.alloc(4000, 7)]);
  const sendApk = (cookie, buffer, name = 'app.apk') => {
    const fd = new FormData();
    fd.append('versionName', '1.0.0');
    fd.append('file', new Blob([buffer]), name);
    return fetch(`${BASE}/api/admin/app/apk`, { method: 'POST', headers: { Cookie: cookie }, body: fd });
  };

  await t.test('só administradores configuram o app', async () => {
    assert.equal((await marina('GET', '/api/admin/app')).status, 403);
    assert.equal((await sendApk(marinaLogin.cookie, apk)).status, 403);
  });

  await t.test('desligado: ninguém baixa', async () => {
    await alex('PUT', '/api/admin/app', { enabled: false, allowAll: false });
    assert.equal((await marina('GET', '/api/app/status')).data.available, false);
    assert.equal((await marina('GET', '/api/app/android')).status, 403);
  });

  await t.test('admin publica o APK (e recusa arquivo que não é APK)', async () => {
    assert.equal((await sendApk(alexLogin.cookie, Buffer.alloc(5000, 1), 'foto.apk')).status, 400);
    const res = await sendApk(alexLogin.cookie, apk);
    assert.equal(res.status, 201);
    const info = await res.json();
    assert.equal(info.release.size, apk.length);
    assert.equal(info.release.versionName, '1.0.0');
  });

  await t.test('liberado só para quem foi escolhido', async () => {
    await alex('PUT', '/api/admin/app', { enabled: true, allowAll: false });
    await alex('PUT', `/api/admin/users/${marinaId}/app-access`, { allowed: true });
    const status = (await marina('GET', '/api/app/status')).data;
    assert.equal(status.available, true);
    assert.equal(status.versionName, '1.0.0');
    const dl = await fetch(`${BASE}/api/app/android`, { headers: { Cookie: marinaLogin.cookie } });
    assert.equal(dl.status, 200);
    assert.equal(dl.headers.get('content-type'), 'application/vnd.android.package-archive');
    assert.ok(Buffer.from(await dl.arrayBuffer()).equals(apk));
    // Felipe não foi escolhido
    assert.equal((await felipe('GET', '/api/app/status')).data.available, false);
    assert.equal((await felipe('GET', '/api/app/android')).status, 403);
  });

  await t.test('quem não foi liberado não usa o chat pelo app', async () => {
    const blocked = await inApp(felipeLogin.cookie, '/api/conversations');
    assert.equal(blocked.status, 403);
    assert.equal((await blocked.json()).code, 'APP_BLOCKED');
    assert.equal((await inApp(felipeLogin.cookie, '/api/app/status')).status, 200);
    assert.equal((await inApp(marinaLogin.cookie, '/api/conversations')).status, 200);
    // No navegador, Felipe continua usando normalmente
    assert.equal((await felipe('GET', '/api/conversations')).status, 200);
  });

  await t.test('"todos os colaboradores" libera para qualquer conta ativa', async () => {
    await alex('PUT', '/api/admin/app', { allowAll: true });
    assert.equal((await felipe('GET', '/api/app/status')).data.available, true);
  });

  await t.test('desligar bloqueia todo mundo de novo', async () => {
    await alex('PUT', '/api/admin/app', { enabled: false });
    assert.equal((await marina('GET', '/api/app/status')).data.available, false);
    assert.equal((await inApp(marinaLogin.cookie, '/api/conversations')).status, 403);
    await alex('PUT', '/api/admin/app', { allowAll: false });
    await alex('PUT', `/api/admin/users/${marinaId}/app-access`, { allowed: false });
  });
});

/*
 * Notificações no celular. Precisa de um servidor de teste com Firebase falso:
 *   FIREBASE_SERVICE_ACCOUNT=<conta de serviço de teste> FCM_API_BASE=<mock> e RUVOLO_FCM_MOCK=<mock>
 * O mock responde GET /sent (notificações recebidas) e GET /reset.
 */
const FCM_MOCK = process.env.RUVOLO_FCM_MOCK;
test('notificações no celular (estilo WhatsApp)', { skip: skip || (FCM_MOCK ? false : 'defina RUVOLO_FCM_MOCK') }, async (t) => {
  const alexLogin = await login('alex@ruvolo.com');
  const marinaLogin = await login('marina@ruvolo.com');
  const felipeLogin = await login('felipe@ruvolo.com');
  const alex = client(alexLogin.cookie);
  const marina = client(marinaLogin.cookie);
  const felipe = client(felipeLogin.cookie);
  const marinaId = (await marina('GET', '/api/auth/me')).data.user.id;
  const felipeId = (await felipe('GET', '/api/auth/me')).data.user.id;
  const sent = async () => {
    await new Promise((r) => setTimeout(r, 400)); // o envio não atrasa a resposta da mensagem
    return (await (await fetch(`${FCM_MOCK}/sent`)).json()).sent;
  };
  const reset = () => fetch(`${FCM_MOCK}/reset`);
  const tokenMarina = `tok-marina-${'a'.repeat(40)}`;
  const tokenFelipe = `tok-felipe-${'b'.repeat(40)}`;

  await alex('PUT', '/api/admin/app', { enabled: true, allowAll: false });
  await alex('PUT', `/api/admin/users/${marinaId}/app-access`, { allowed: true });
  await alex('PUT', `/api/admin/users/${felipeId}/app-access`, { allowed: false });
  const direct = (await alex('POST', '/api/conversations/direct', { userId: marinaId })).data;

  await t.test('o celular se registra e o status indica notificações ativas', async () => {
    assert.equal((await marina('POST', '/api/push/token', { token: 'curto' })).status, 400);
    const res = await marina('POST', '/api/push/token', { token: tokenMarina });
    assert.equal(res.status, 200);
    assert.equal(res.data.enabled, true);
    assert.equal((await marina('POST', '/api/push/token', { token: `dead-${'c'.repeat(40)}` })).status, 200);
    assert.equal((await felipe('POST', '/api/push/token', { token: tokenFelipe })).status, 200);
    assert.equal((await marina('GET', '/api/app/status')).data.push, true);
  });

  await t.test('mensagem nova chega com nome, texto e contador; token morto é removido', async () => {
    await reset();
    await alex('POST', `/api/conversations/${direct.id}/messages`, { body: 'Bom dia, Marina!' });
    let list = await sent();
    assert.equal(list.length, 1);
    const n = list[0];
    assert.equal(n.token, tokenMarina);
    assert.match(n.notification.title, /Alex/);
    assert.match(n.notification.body, /^Bom dia, Marina!/);
    const before = n.android.notification.notification_count;
    assert.equal(n.data.conversationId, String(direct.id));
    assert.equal(n.android.notification.tag, `conv-${direct.id}`);
    assert.equal(n.android.notification.channel_id, 'mensagens');
    assert.equal(n.android.priority, 'HIGH');
    await reset();
    await alex('POST', `/api/conversations/${direct.id}/messages`, { body: 'Pode me ligar?' });
    list = await sent();
    assert.equal(list.length, 1); // o token "morto" foi apagado no envio anterior
    assert.equal(list[0].android.notification.notification_count, before + 1);
    assert.equal(list[0].notification.body, `Pode me ligar?\n(${before + 1} mensagens novas)`);
  });

  await t.test('quem enviou não recebe; conversa silenciada não notifica', async () => {
    await reset();
    await marina('POST', `/api/conversations/${direct.id}/messages`, { body: 'Já te ligo' });
    assert.equal((await sent()).length, 0);
    await marina('PATCH', `/api/conversations/${direct.id}/mute`, { muted: true });
    await alex('POST', `/api/conversations/${direct.id}/messages`, { body: 'Silêncio' });
    assert.equal((await sent()).length, 0);
    await marina('PATCH', `/api/conversations/${direct.id}/mute`, { muted: false });
  });

  await t.test('grupo: título é o grupo e o texto mostra quem escreveu; sem permissão do app não recebe', async () => {
    const group = (await alex('POST', '/api/conversations/group', { name: 'Notificações teste', memberIds: [marinaId, felipeId] })).data;
    await reset();
    await alex('POST', `/api/conversations/${group.id}/messages`, { body: 'Reunião às 15h' });
    const list = await sent();
    assert.deepEqual(list.map((n) => n.token), [tokenMarina]); // Felipe não tem o app liberado
    assert.equal(list[0].notification.title, 'Notificações teste');
    assert.match(list[0].notification.body, /^Alex.*: Reunião às 15h$/);
  });

  await t.test('ao sair da conta o celular para de receber', async () => {
    await marina('POST', '/api/push/token/remove', { token: tokenMarina });
    await reset();
    await alex('POST', `/api/conversations/${direct.id}/messages`, { body: 'Ainda aí?' });
    assert.equal((await sent()).length, 0);
  });
});
