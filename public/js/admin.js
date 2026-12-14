/**
 * Painel do administrador: contas dos colaboradores e exportação de conversas.
 * As ferramentas de interface (modal, menu, toast…) vêm do app principal.
 */
let ctx = null; // { state, api, icons, U, openModal, openMenu, confirmDialog, toast, avatarHtml, startChat }
let root = null;
let users = [];
const view = { query: '', filter: 'all', tab: 'users' };
let reports = [];
let openReports = 0;
let appInfo = null; // { enabled, allowAll, release }
const appView = { query: '' };

const $ = (sel, el = root) => el.querySelector(sel);

export async function openAdmin(tools) {
  ctx = tools;
  if (!root) build();
  root.classList.remove('hidden');
  document.addEventListener('keydown', onKey);
  render();
  await Promise.all([load(), loadReportCount()]);
}

async function loadReportCount() {
  try {
    adminReportsChanged((await ctx.api.get('/api/admin/reports/count')).open);
  } catch {
    /* ignore */
  }
}

/** Atualiza o contador de denúncias abertas (chamado também pelo tempo real). */
export function adminReportsChanged(open) {
  openReports = open;
  const badge = root?.querySelector('[data-count]');
  if (badge) {
    badge.textContent = open;
    badge.classList.toggle('hidden', !open);
  }
  if (root && !root.classList.contains('hidden') && view.tab === 'reports') loadReports();
}

async function loadReports() {
  try {
    reports = await ctx.api.get('/api/admin/reports');
    renderReports();
  } catch (err) {
    ctx.toast(err.message, 'error');
  }
}

function setTab(tab) {
  view.tab = tab;
  root.querySelectorAll('[data-tab]').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  root.querySelectorAll('[data-pane]').forEach((p) => p.classList.toggle('hidden', p.dataset.pane !== tab));
  if (tab === 'reports') loadReports();
  if (tab === 'app') loadApp();
}

function renderReports() {
  const { U } = ctx;
  const list = root.querySelector('.report-list');
  if (!reports.length) {
    list.innerHTML = '<div class="admin-empty">Nenhuma denúncia recebida. 🎉</div>';
    return;
  }
  const date = (iso) => new Date(iso).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
  const outcome = { deleted: 'Mensagem apagada', dismissed: 'Arquivada sem alterações' };
  list.innerHTML = reports
    .map(
      (r) => `<article class="report ${r.resolvedAt ? 'done' : ''}">
        <div class="report-head"><span><strong>${U.esc(r.reporter)}</strong> denunciou uma mensagem de <strong>${U.esc(r.senderName)}</strong></span>
          <span>${date(r.createdAt)}</span></div>
        <div class="report-msg"><small>${U.esc(r.conversation)}</small>${U.esc(r.snapshot || '(sem texto)')}</div>
        <div class="report-reason"><strong>Motivo:</strong> ${U.esc(r.reason)}</div>
        ${
          r.resolvedAt
            ? `<div class="report-head"><span>✓ ${U.esc(outcome[r.resolution] || 'Resolvida')} em ${date(r.resolvedAt)}</span></div>`
            : `<div class="report-actions">
                <button class="btn ghost btn-sm" data-resolve="${r.id}" data-action="dismiss">Arquivar sem alterações</button>
                ${r.messageDeleted ? '<span class="hint">A mensagem já foi apagada</span>' : `<button class="btn danger btn-sm" data-resolve="${r.id}" data-action="delete">Apagar a mensagem para todos</button>`}
              </div>`
        }
      </article>`,
    )
    .join('');
}

async function resolveReport(id, action) {
  if (action === 'delete' && !(await ctx.confirmDialog('Apagar esta mensagem para todos os participantes da conversa?', 'Apagar', true))) return;
  try {
    reports = await ctx.api.post(`/api/admin/reports/${id}/resolve`, { action });
    renderReports();
    adminReportsChanged(reports.filter((r) => !r.resolvedAt).length);
    ctx.toast(action === 'delete' ? 'Mensagem apagada e denúncia resolvida.' : 'Denúncia arquivada.');
  } catch (err) {
    ctx.toast(err.message, 'error');
  }
}

function closeAdmin() {
  root?.classList.add('hidden');
  document.removeEventListener('keydown', onKey);
}

function onKey(e) {
  if (e.key === 'Escape' && !document.querySelector('.modal-backdrop, .menu')) closeAdmin();
}

/** Chamado pelo app quando chegam atualizações de usuários/presença em tempo real. */
export function adminRefresh() {
  if (!root || root.classList.contains('hidden')) return;
  for (const u of users) {
    const live = ctx.state.users.get(u.id);
    if (live) Object.assign(u, { online: live.online, status: live.status, lastSeen: live.lastSeen });
  }
  render();
}

async function load() {
  try {
    users = await ctx.api.get('/api/admin/users');
    render();
  } catch (err) {
    ctx.toast(err.message, 'error');
    if (err.status === 403) closeAdmin();
  }
}

function build() {
  const { icons } = ctx;
  root = document.createElement('section');
  root.className = 'admin hidden';
  root.setAttribute('aria-label', 'Painel do administrador');
  root.innerHTML = `
    <header class="admin-head">
      <button class="icon-btn" data-act="close" title="Voltar ao chat" aria-label="Voltar ao chat">${icons.back}</button>
      <h1>Painel do administrador<small>Contas de acesso dos colaboradores</small></h1>
      <button class="btn primary" data-act="new">${icons.userPlus}<span>Novo usuário</span></button>
    </header>
    <div class="admin-body"><div class="admin-inner">
      <nav class="admin-tabs">
        <button data-tab="users" class="active">${icons.users}Usuários</button>
        <button data-tab="reports">${icons.flag}Denúncias <span class="badge hidden" data-count></span></button>
        <button data-tab="app">${icons.smartphone}Aplicativo</button>
      </nav>
      <div class="report-list hidden" data-pane="reports"></div>
      <div class="app-pane hidden" data-pane="app">
        <section class="app-card">
          <div class="app-card-head">
            <div class="app-ic">${icons.smartphone}</div>
            <div class="app-card-text"><h2>Aplicativo para celular (Android)</h2>
              <p>Quando liberado, quem tiver permissão vê <strong>“Baixar app para celular”</strong> no menu do chat. Quem não tiver permissão não consegue baixar nem usar o app.</p></div>
            <button type="button" class="app-switch" data-app-enabled role="switch" aria-label="Liberar o aplicativo"><span class="switch"></span><span class="app-switch-label"></span></button>
          </div>
        </section>
        <section class="app-card">
          <h3>Versão publicada</h3>
          <div class="app-release"></div>
          <form class="app-upload">
            <label class="app-file">${icons.upload}<span data-file-name>Escolher arquivo .apk</span><input type="file" name="file" accept=".apk,application/vnd.android.package-archive" hidden></label>
            <input name="versionName" maxlength="40" placeholder="Versão (ex.: 1.0.0)" aria-label="Versão">
            <button class="btn primary" type="submit">Publicar versão</button>
            <div class="progress hidden"><span></span></div>
          </form>
        </section>
        <section class="app-card">
          <h3>Quem pode baixar</h3>
          <div class="radio-list app-who">
            <label><input type="radio" name="app-who" value="all"> <span><strong>Todos os colaboradores</strong><small>Qualquer pessoa com conta ativa</small></span></label>
            <label><input type="radio" name="app-who" value="chosen"> <span><strong>Somente as pessoas escolhidas</strong><small>Marque abaixo quem pode baixar</small></span></label>
          </div>
          <div class="app-people">
            <div class="app-people-head"><div class="search">${icons.search}<input type="search" data-app-search placeholder="Buscar pessoa" autocomplete="off" aria-label="Buscar pessoa"></div><span class="app-count"></span></div>
            <ul class="app-people-list"></ul>
          </div>
        </section>
      </div>
      <div data-pane="users" style="display:contents">
      <div class="admin-stats"></div>
      <div class="admin-tools">
        <div class="search">${icons.search}<input type="search" data-search placeholder="Buscar por nome, e-mail, setor ou ramal" autocomplete="off" aria-label="Buscar usuários"></div>
        <nav class="filters">
          <button class="chip active" data-filter="all">Todos</button>
          <button class="chip" data-filter="active">Ativos</button>
          <button class="chip" data-filter="inactive">Desativados</button>
          <button class="chip" data-filter="admin">Administradores</button>
        </nav>
      </div>
      <div class="admin-table-wrap">
        <table class="admin-table">
          <thead><tr>
            <th>Colaborador</th><th class="col-hide">Setor</th><th class="col-hide">Ramal</th><th>Função</th><th>Situação</th>
            <th class="col-hide">Último acesso</th><th class="col-num col-hide">Mensagens</th><th></th>
          </tr></thead>
          <tbody></tbody>
        </table>
      </div>
      </div>
    </div></div>`;
  document.body.append(root);

  root.addEventListener('click', (e) => {
    const tab = e.target.closest('[data-tab]');
    if (tab) return setTab(tab.dataset.tab);
    if (e.target.closest('[data-app-enabled]')) return saveApp({ enabled: !appInfo?.enabled });
    const grant = e.target.closest('[data-grant]');
    if (grant) return setAppAccess(Number(grant.dataset.grant), !grant.querySelector('.switch').classList.contains('on'));
    const resolve = e.target.closest('[data-resolve]');
    if (resolve) return resolveReport(Number(resolve.dataset.resolve), resolve.dataset.action);
    const act = e.target.closest('[data-act]');
    const chip = e.target.closest('[data-filter]');
    if (chip) {
      view.filter = chip.dataset.filter;
      root.querySelectorAll('[data-filter]').forEach((c) => c.classList.toggle('active', c === chip));
      return renderRows();
    }
    if (!act) return;
    const user = users.find((u) => u.id === Number(act.dataset.id));
    if (act.dataset.act === 'close') closeAdmin();
    if (act.dataset.act === 'new') openUserForm();
    if (act.dataset.act === 'edit' && user) openUserForm(user);
    if (act.dataset.act === 'more' && user) openRowMenu(act, user);
  });
  root.addEventListener('change', (e) => {
    if (e.target.name === 'app-who') saveApp({ allowAll: e.target.value === 'all' });
    if (e.target.matches('.app-upload input[type=file]')) {
      $('[data-file-name]').textContent = e.target.files[0]?.name || 'Escolher arquivo .apk';
    }
  });
  $('.app-upload').addEventListener('submit', uploadApk);
  $('[data-app-search]').addEventListener('input', (e) => {
    appView.query = e.target.value;
    renderAppPeople();
  });
  $('[data-search]').addEventListener('input', (e) => {
    view.query = e.target.value;
    renderRows();
  });
}

/* ----------------------------------------------------------------------------
 * Renderização
 * ------------------------------------------------------------------------- */
function render() {
  if (!root) return;
  const active = users.filter((u) => u.active);
  const stats = [
    [users.length, 'contas cadastradas'],
    [active.length, 'contas ativas'],
    [active.filter((u) => u.online).length, 'online agora'],
    [active.filter((u) => u.role === 'admin').length, 'administradores'],
  ];
  $('.admin-stats').innerHTML = stats.map(([n, label]) => `<div class="stat"><strong>${n}</strong><span>${label}</span></div>`).join('');
  renderRows();
}

function lastAccess(u) {
  const { U } = ctx;
  if (u.online) return 'Online agora';
  if (!u.lastSeen) return u.messageCount ? 'Sem registro' : 'Nunca acessou';
  return U.lastSeen(u.lastSeen).replace('visto por último ', '').replace(/^./, (c) => c.toUpperCase());
}

function renderRows() {
  const { U, icons, avatarHtml, state } = ctx;
  const q = U.norm(view.query);
  const list = users.filter((u) => {
    if (view.filter === 'active' && !u.active) return false;
    if (view.filter === 'inactive' && u.active) return false;
    if (view.filter === 'admin' && u.role !== 'admin') return false;
    return !q || U.norm(`${u.name} ${u.email} ${u.department} ${u.extension || ''}`).includes(q);
  });
  const body = $('tbody');
  if (!list.length) {
    body.innerHTML = `<tr><td colspan="8" class="admin-empty">${users.length ? 'Nenhum usuário encontrado.' : 'Carregando…'}</td></tr>`;
    return;
  }
  body.innerHTML = list
    .map((u) => {
      const me = u.id === state.me.id;
      const situation = !u.active
        ? '<span class="pill off"><i></i>Desativado</span>'
        : u.online
          ? '<span class="pill on"><i></i>Online</span>'
          : '<span class="pill idle"><i></i>Ativo</span>';
      return `<tr class="${u.active ? '' : 'inactive'}">
        <td class="col-user"><div class="cell-user">${avatarHtml({ name: u.name, color: u.color, size: 40 })}
          <div class="member-info"><strong>${U.esc(u.name)}${me ? ' (você)' : ''}</strong><small>${U.esc(u.email)}</small></div></div></td>
        <td class="col-hide">${U.esc(u.department || '—')}</td>
        <td class="col-hide">${U.esc(u.extension || '—')}</td>
        <td><span class="role-tag ${u.role === 'admin' ? '' : 'role-member'}">${u.role === 'admin' ? 'Administrador' : 'Membro'}</span></td>
        <td>${situation}</td>
        <td class="col-hide">${U.esc(lastAccess(u))}</td>
        <td class="col-num col-hide">${u.messageCount.toLocaleString('pt-BR')}</td>
        <td class="col-actions">
          <button class="icon-btn" data-act="edit" data-id="${u.id}" title="Editar" aria-label="Editar ${U.esc(u.name)}">${icons.edit}</button>
          <button class="icon-btn" data-act="more" data-id="${u.id}" title="Mais ações" aria-label="Mais ações">${icons.more}</button>
        </td>
      </tr>`;
    })
    .join('');
}

/* ----------------------------------------------------------------------------
 * Ações
 * ------------------------------------------------------------------------- */
function openRowMenu(anchor, u) {
  const me = u.id === ctx.state.me.id;
  const items = [
    { label: u.name },
    { text: 'Editar dados', icon: 'edit', action: () => openUserForm(u) },
    { text: 'Redefinir senha', icon: 'key', action: () => openPasswordReset(u) },
    { text: 'Exportar conversas', icon: 'download', action: () => openExport(u) },
  ];
  if (!me && u.active) items.push({ text: 'Enviar mensagem', icon: 'chat', action: () => chatWith(u) });
  if (!me) {
    items.push({ text: 'Encerrar sessões abertas', icon: 'logout', action: () => endSessions(u) });
    items.push('-');
    items.push(
      u.active
        ? { text: 'Desativar acesso', icon: 'ban', danger: true, action: () => setActive(u, false) }
        : { text: 'Reativar acesso', icon: 'unlock', action: () => setActive(u, true) },
    );
    items.push({ text: 'Excluir definitivamente', icon: 'trash', danger: true, action: () => removeUser(u) });
  }
  ctx.openMenu(anchor, items);
}

async function chatWith(u) {
  try {
    await ctx.startChat(u.id);
    closeAdmin();
  } catch (err) {
    ctx.toast(err.message, 'error');
  }
}

function upsert(user) {
  const i = users.findIndex((x) => x.id === user.id);
  if (i >= 0) users[i] = user;
  else users.push(user);
  users.sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
  render();
}

function openUserForm(u = null) {
  const { U, openModal, api, toast } = ctx;
  const editing = Boolean(u);
  const me = editing && u.id === ctx.state.me.id;
  const { body, close } = openModal(
    editing ? 'Editar usuário' : 'Novo usuário',
    `<form class="user-form">
      <div class="form-grid">
        <label class="full">Nome completo<input name="name" maxlength="80" required value="${U.esc(u?.name || '')}" placeholder="Ex.: Ana Pereira"></label>
        <label class="full">E-mail de acesso<input name="email" type="email" maxlength="120" required value="${U.esc(u?.email || '')}" placeholder="nome@ruvolo.com.br"></label>
        <label>Setor<input name="department" maxlength="60" value="${U.esc(u?.department || '')}" placeholder="Ex.: Comercial"></label>
        <label>Ramal<input name="extension" inputmode="numeric" maxlength="10" pattern="[0-9]*" value="${U.esc(u?.extension || '')}" placeholder="Ex.: 2045"></label>
        <label>Função
          <select name="role" ${me ? 'disabled' : ''}>
            <option value="member" ${u?.role !== 'admin' ? 'selected' : ''}>Membro</option>
            <option value="admin" ${u?.role === 'admin' ? 'selected' : ''}>Administrador</option>
          </select>
        </label>
        ${
          editing
            ? `<label class="check-row full"><input type="checkbox" name="active" ${u.active ? 'checked' : ''} ${me ? 'disabled' : ''}> Conta ativa (pode entrar no chat)</label>`
            : `<label class="full">Senha inicial<input name="password" type="text" minlength="6" autocomplete="new-password" placeholder="Deixe em branco para gerar automaticamente">
                <span class="hint">Mínimo de 6 caracteres. A pessoa pode trocá-la depois em "Editar perfil".</span></label>`
        }
      </div>
      <p class="form-error"></p>
      <div class="modal-actions"><button type="button" class="btn ghost" data-close>Cancelar</button>
        <button class="btn primary" type="submit">${editing ? 'Salvar alterações' : 'Criar conta'}</button></div>
    </form>`,
    { width: 520 },
  );
  const form = body.querySelector('form');
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const error = form.querySelector('.form-error');
    const button = form.querySelector('button[type=submit]');
    error.textContent = '';
    button.disabled = true;
    const data = Object.fromEntries(new FormData(form));
    try {
      if (editing) {
        const payload = { name: data.name, email: data.email, department: data.department, extension: data.extension };
        if (!me) Object.assign(payload, { role: data.role, active: form.elements.active.checked });
        upsert(await api.patch(`/api/admin/users/${u.id}`, payload));
        close();
        toast('Dados atualizados.');
      } else {
        const res = await api.post('/api/admin/users', data);
        upsert(res.user);
        close();
        showCredentials(res.user, res.password || data.password, 'Conta criada');
      }
    } catch (err) {
      error.textContent = err.message;
    } finally {
      button.disabled = false;
    }
  });
}

function showCredentials(user, password, title) {
  const { U, openModal, toast, icons } = ctx;
  const text = `Acesso ao chat Ruvolo • Conexão Interna\nEndereço: ${location.origin}\nE-mail: ${user.email}\nSenha: ${password}`;
  const { body } = openModal(
    title,
    `<p class="modal-text">Envie estes dados para <strong>${U.esc(user.name)}</strong>. Por segurança, a senha não será mostrada de novo.</p>
     <div class="cred-box"><span>Endereço: <code>${U.esc(location.origin)}</code></span><span>E-mail: <code>${U.esc(user.email)}</code></span><span>Senha: <code>${U.esc(password)}</code></span></div>
     <div class="modal-actions"><button class="btn ghost" data-copy>${icons.clip}Copiar dados</button><button class="btn primary" data-close>Concluir</button></div>`,
    { width: 460 },
  );
  body.querySelector('[data-copy]').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(text);
      toast('Dados copiados.');
    } catch {
      toast('Não foi possível copiar. Selecione o texto manualmente.', 'error');
    }
  });
}

function openPasswordReset(u) {
  const { U, openModal, api } = ctx;
  const me = u.id === ctx.state.me.id;
  const { body, close } = openModal(
    'Redefinir senha',
    `<form>
      <p class="modal-text">Nova senha para <strong>${U.esc(u.name)}</strong>.${me ? '' : ' As sessões abertas dessa pessoa serão encerradas.'}</p>
      <label>Nova senha<input name="password" type="text" minlength="6" autocomplete="new-password" placeholder="Deixe em branco para gerar automaticamente"></label>
      <p class="form-error"></p>
      <div class="modal-actions"><button type="button" class="btn ghost" data-close>Cancelar</button><button class="btn primary" type="submit">Redefinir</button></div>
    </form>`,
    { width: 440 },
  );
  const form = body.querySelector('form');
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const typed = form.elements.password.value;
    try {
      const res = await api.post(`/api/admin/users/${u.id}/password`, { password: typed });
      close();
      showCredentials(u, res.password || typed, 'Senha redefinida');
    } catch (err) {
      form.querySelector('.form-error').textContent = err.message;
    }
  });
}

async function endSessions(u) {
  if (!(await ctx.confirmDialog(`Desconectar ${u.name} de todos os dispositivos? A pessoa precisará entrar de novo.`, 'Encerrar sessões'))) return;
  try {
    await ctx.api.post(`/api/admin/users/${u.id}/logout`);
    ctx.toast('Sessões encerradas.');
  } catch (err) {
    ctx.toast(err.message, 'error');
  }
}

async function setActive(u, active) {
  const question = active
    ? `Reativar o acesso de ${u.name}?`
    : `Desativar o acesso de ${u.name}? A pessoa é desconectada na hora e não consegue mais entrar. O histórico de conversas é mantido.`;
  if (!(await ctx.confirmDialog(question, active ? 'Reativar' : 'Desativar', !active))) return;
  try {
    upsert(await ctx.api.patch(`/api/admin/users/${u.id}`, { active }));
    ctx.toast(active ? 'Acesso reativado.' : 'Acesso desativado.');
  } catch (err) {
    ctx.toast(err.message, 'error');
  }
}

async function removeUser(u) {
  const ok = await ctx.confirmDialog(
    `Excluir ${u.name} definitivamente? Esta ação não pode ser desfeita. As mensagens enviadas continuam nas conversas como "Usuário removido". Se quiser apenas bloquear o acesso, use "Desativar acesso".`,
    'Excluir',
    true,
  );
  if (!ok) return;
  try {
    await ctx.api.del(`/api/admin/users/${u.id}`);
    users = users.filter((x) => x.id !== u.id);
    render();
    ctx.toast('Conta excluída.');
  } catch (err) {
    ctx.toast(err.message, 'error');
  }
}

/* ----------------------------------------------------------------------------
 * Exportação de conversas
 * ------------------------------------------------------------------------- */
async function openExport(u) {
  const { U, openModal, api, toast, icons } = ctx;
  let convs;
  try {
    convs = await api.get(`/api/admin/users/${u.id}/conversations`);
  } catch (err) {
    return toast(err.message, 'error');
  }
  if (!convs.length) return toast(`${u.name} ainda não participa de nenhuma conversa.`);

  const { body, close } = openModal(
    `Exportar conversas de ${U.firstName(u.name)}`,
    `<form class="export-form">
      <label class="check-row"><input type="checkbox" data-all checked> Todas as conversas (${convs.length})</label>
      <ul class="export-list">${convs
        .map(
          (c) => `<li><label><input type="checkbox" name="conv" value="${c.id}" checked>
            <span class="name" title="${U.esc(c.participants.join(', '))}">${c.type === 'group' ? '👥 ' : ''}${U.esc(c.title)}</span></label>
            <span class="meta">${c.messageCount} msg</span></li>`,
        )
        .join('')}</ul>
      <div class="form-grid">
        <label>De (opcional)<input type="date" name="from"></label>
        <label>Até (opcional)<input type="date" name="to"></label>
        <label class="full">Formato
          <select name="format">
            <option value="txt">Texto (.txt) — fácil de ler, igual a exportação do WhatsApp</option>
            <option value="csv">Planilha (.csv) — abre no Excel</option>
            <option value="json">JSON (.json) — para sistemas</option>
          </select>
        </label>
      </div>
      <p class="hint">Os arquivos enviados não vão junto: o arquivo lista o nome de cada anexo.</p>
      <p class="form-error"></p>
      <div class="modal-actions"><button type="button" class="btn ghost" data-close>Cancelar</button>
        <button class="btn primary" type="submit">${icons.download}Baixar</button></div>
    </form>`,
    { width: 540 },
  );
  const form = body.querySelector('form');
  const all = form.querySelector('[data-all]');
  const boxes = [...form.querySelectorAll('input[name=conv]')];
  all.addEventListener('change', () => boxes.forEach((b) => (b.checked = all.checked)));
  boxes.forEach((b) => b.addEventListener('change', () => (all.checked = boxes.every((x) => x.checked))));

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const error = form.querySelector('.form-error');
    const button = form.querySelector('button[type=submit]');
    error.textContent = '';
    const chosen = boxes.filter((b) => b.checked).map((b) => b.value);
    if (!chosen.length) return (error.textContent = 'Selecione pelo menos uma conversa.');
    const params = new URLSearchParams({ format: form.elements.format.value });
    if (chosen.length < boxes.length) params.set('conversations', chosen.join(','));
    if (form.elements.from.value) params.set('from', form.elements.from.value);
    if (form.elements.to.value) params.set('to', form.elements.to.value);
    button.disabled = true;
    try {
      const res = await fetch(`/api/admin/users/${u.id}/export?${params}`, { credentials: 'same-origin' });
      if (!res.ok) throw new Error((await res.json().catch(() => null))?.error || 'Falha ao exportar.');
      const name = /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') || '')?.[1] || 'conversas.txt';
      const url = URL.createObjectURL(await res.blob());
      const a = Object.assign(document.createElement('a'), { href: url, download: name });
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
      close();
      toast('Exportação concluída.');
    } catch (err) {
      error.textContent = err.message;
    } finally {
      button.disabled = false;
    }
  });
}

/* ----------------------------------------------------------------------------
 * Aplicativo para celular
 * ------------------------------------------------------------------------- */
async function loadApp() {
  try {
    appInfo = await ctx.api.get('/api/admin/app');
    renderApp();
  } catch (err) {
    ctx.toast(err.message, 'error');
  }
}

async function saveApp(changes) {
  try {
    appInfo = await ctx.api.put('/api/admin/app', changes);
    renderApp();
    if (changes.enabled !== undefined) ctx.toast(appInfo.enabled ? 'Aplicativo liberado.' : 'Aplicativo desativado: ninguém consegue baixar nem usar.');
  } catch (err) {
    ctx.toast(err.message, 'error');
    renderApp();
  }
}

async function setAppAccess(id, allowed) {
  const u = users.find((x) => x.id === id);
  try {
    const res = await ctx.api.put(`/api/admin/users/${id}/app-access`, { allowed });
    if (u) u.appAccess = res.appAccess;
    renderAppPeople();
  } catch (err) {
    ctx.toast(err.message, 'error');
  }
}

async function uploadApk(e) {
  e.preventDefault();
  const form = e.currentTarget;
  const file = form.elements.file.files[0];
  if (!file) return ctx.toast('Escolha o arquivo .apk do aplicativo.', 'error');
  const button = form.querySelector('button[type=submit]');
  const bar = form.querySelector('.progress');
  const data = new FormData();
  data.append('versionName', form.elements.versionName.value.trim());
  data.append('file', file, file.name);
  button.disabled = true;
  bar.classList.remove('hidden');
  try {
    appInfo = await ctx.api.upload('/api/admin/app/apk', data, (p) => (bar.firstElementChild.style.width = `${Math.round(p * 100)}%`));
    form.reset();
    $('[data-file-name]').textContent = 'Escolher arquivo .apk';
    renderApp();
    ctx.toast('Nova versão do aplicativo publicada.');
  } catch (err) {
    ctx.toast(err.message, 'error');
  } finally {
    button.disabled = false;
    bar.classList.add('hidden');
    bar.firstElementChild.style.width = '0%';
  }
}

function renderApp() {
  if (!appInfo) return;
  const { U } = ctx;
  const sw = $('[data-app-enabled]');
  sw.querySelector('.switch').classList.toggle('on', appInfo.enabled);
  sw.setAttribute('aria-checked', String(appInfo.enabled));
  sw.querySelector('.app-switch-label').textContent = appInfo.enabled ? 'Liberado' : 'Desativado';
  sw.classList.toggle('on', appInfo.enabled);

  const r = appInfo.release;
  $('.app-release').innerHTML = r
    ? `<div class="app-release-row"><strong>${U.esc(r.versionName || 'Sem número de versão')}</strong>
        <span>${U.fileSize(r.size)} • publicada em ${new Date(r.uploadedAt).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}</span>
        <small title="Código de verificação (SHA-256)">SHA-256: ${U.esc(r.sha256)}</small></div>`
    : '<p class="muted">Nenhuma versão publicada ainda. Envie o arquivo .apk do aplicativo para liberar o download.</p>';

  root.querySelectorAll('[name=app-who]').forEach((radio) => (radio.checked = radio.value === (appInfo.allowAll ? 'all' : 'chosen')));
  $('.app-people').classList.toggle('disabled', appInfo.allowAll);
  renderAppPeople();
}

function renderAppPeople() {
  if (!appInfo) return;
  const { U, avatarHtml } = ctx;
  const q = U.norm(appView.query);
  const list = users.filter((u) => u.active && (!q || U.norm(`${u.name} ${u.email} ${u.department}`).includes(q)));
  const granted = users.filter((u) => u.active && u.appAccess).length;
  $('.app-count').textContent = appInfo.allowAll ? 'Todos liberados' : `${granted} ${granted === 1 ? 'pessoa liberada' : 'pessoas liberadas'}`;
  $('.app-people-list').innerHTML = list.length
    ? list
        .map((u) => {
          const on = appInfo.allowAll || u.appAccess;
          return `<li>${avatarHtml({ name: u.name, color: u.color, size: 38 })}
            <div class="member-info"><strong>${U.esc(u.name)}</strong><small>${U.esc(u.department || u.email)}</small></div>
            <button type="button" class="app-switch" data-grant="${u.id}" role="switch" aria-checked="${on}" aria-label="Permitir que ${U.esc(u.name)} baixe o app" ${appInfo.allowAll ? 'disabled' : ''}><span class="switch ${on ? 'on' : ''}"></span></button></li>`;
        })
        .join('')
    : '<li class="admin-empty">Ninguém encontrado.</li>';
}
