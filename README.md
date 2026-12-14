# Ruvolo • Conexão Interna

Chat corporativo interno (no estilo WhatsApp) para os colaboradores da Ruvolo trocarem mensagens, arquivos e informações em tempo real.

## Funcionalidades

- **Somente login**: as contas são criadas pelo administrador no **Painel do administrador** (editar, desativar, redefinir senha, encerrar sessões e exportar conversas). Sessão segura com cookie httpOnly + JWT e senhas com bcrypt.
- **Responder mensagens** (arrastando a mensagem para o lado ou pelo botão de resposta), **modo noturno** e **papel de parede** com desenhos de copos e taças ou cor sólida.
- **Conversas individuais e em grupo**, com mensagens em **tempo real** (WebSocket).
- **Confirmações de envio, entrega e leitura**: ✓ enviada • ✓✓ entregue • ✓✓ verde lida por todos.
- **"Digitando…"**, **presença online** e **"visto por último"**.
- **Status pessoal**: Disponível, Ocupado ou Ausente.
- **Envio de arquivos** (botão de clipe, arrastar e soltar, ou colar imagem com Ctrl+V), com barra de progresso, pré-visualização de imagens e download protegido. Só quem participa da conversa acessa o arquivo.
- **Contador de não lidas**, filtros (Todas, Não lidas, Grupos) e busca de conversas e colaboradores.
- **Busca de mensagens** dentro da conversa.
- **Gestão de grupos**: criar, editar nome e descrição, adicionar ou remover participantes (administradores), sair do grupo.
- **Silenciar conversas**, **notificações da área de trabalho** e **som** de nova mensagem.
- **Rascunhos** por conversa, histórico paginado (rolagem infinita) e reenvio de mensagens que falharam.
- **Responsivo**: desktop, tablet e celular. No celular, a lista e a conversa abrem em telas separadas, com botão de voltar.
- **Mensagens de voz**: gravar pelo botão de microfone e ouvir com velocidade 1x, 1,5x ou 2x.
- **Ramal** de cada colaborador (único), visível na conversa, nos dados do contato e na **lista de ramais**.
- **Menu da mensagem** (como no WhatsApp): reagir, copiar, baixar, encaminhar, fixar, favoritar, denunciar e apagar.
- **Aplicativo Android** opcional: o administrador liga ou desliga, publica o APK e escolhe quem pode baixar (todos ou pessoas escolhidas), na aba **Aplicativo** do painel.
- **Visualizador de imagens** em tela cheia, com zoom e navegação entre as fotos da conversa.

## Tecnologias

| Camada      | Tecnologia (mesma base do chat-amino-2)                               |
|-------------|------------------------------------------------------------------------|
| Servidor    | Node.js 22+, Express 5, Socket.IO                                      |
| Banco       | PostgreSQL + Prisma (migrações versionadas em `prisma/migrations`)     |
| Arquivos    | Cloudinary (autenticado) ou, sem ele, dentro do próprio PostgreSQL     |
| Imagens     | `sharp`: fotos convertidas para WebP e reduzidas para até 2048 px      |
| Interface   | HTML, CSS e JavaScript puros (sem etapa de build)                      |
| Hospedagem  | Render (Blueprint em `render.yaml`), com `/healthz` e `/readyz`        |
| Testes      | `node --test` (unitários + integração opcional)                        |

## Publicar no Render

O arquivo `render.yaml` cria tudo de uma vez: o banco **ruvolo-chat-db** (PostgreSQL) e o serviço web **ruvolo-chat**.

1. Envie este repositório para o GitHub.
2. No [Render](https://dashboard.render.com), clique em **New > Blueprint** e selecione o repositório.
3. Preencha as variáveis pedidas:
   - `ADMIN_EMAIL` e `ADMIN_PASSWORD`: a primeira conta, com permissão de administrador.
   - `ALLOWED_EMAIL_DOMAIN` (opcional): ex. `ruvolo.com.br`, para que o painel do administrador só aceite contas com e-mail da empresa.
   - `CLOUDINARY_*` (opcional): sem ele, os arquivos ficam no PostgreSQL.
4. Clique em **Apply**. A cada deploy, o servidor aplica as migrações (`prisma migrate deploy`) antes de iniciar.

O `JWT_SECRET` é gerado automaticamente. HTTPS, cookies seguros e proxy reverso já vêm configurados em produção.

> **Plano gratuito do Render:** o serviço "dorme" após 15 minutos sem acesso, e a primeira visita leva cerca de 1 minuto para acordar. O banco gratuito **expira após 30 dias**. Para uso real pela empresa, mude o serviço e o banco para um plano pago (Starter) no painel.

## Desenvolvimento local

1. Copie `.env.example` para `.env` e defina `DATABASE_URL`. Pode ser um PostgreSQL local ou a **External Database URL** do banco do Render (Dashboard > ruvolo-chat-db > Connect).
2. Rode:

```bash
npm install
npm run db:migrate   # cria/atualiza as tabelas
npm start
```

Acesse **http://localhost:3000**.

### Dados de demonstração

Fora de produção, e com o banco vazio, o sistema cria colaboradores e conversas de exemplo (como no protótipo do Figma). Todos usam a senha **`ruvolo123`**:

| Usuário         | E-mail             |
|-----------------|--------------------|
| Alex Santos     | alex@ruvolo.com    |
| Marina Costa    | marina@ruvolo.com  |
| Felipe Mendes   | felipe@ruvolo.com  |
| Carlos Oliveira | carlos@ruvolo.com  |

> Para testar o tempo real, abra uma janela normal com o Alex e uma janela anônima com a Marina.

### Alterando o banco

Edite `prisma/schema.prisma` e gere uma migração nova com `npm run db:new-migration` (use um banco de desenvolvimento, nunca o de produção). O Render aplica a migração no próximo deploy.

### Testes

```bash
npm test                                            # testes unitários
RUVOLO_TEST_URL=http://localhost:3999 npm test      # + integração (servidor com banco de TESTE)
```

Os testes de integração criam grupos, mensagens e contas: rode-os somente contra um banco de teste recém-criado com `SEED_DEMO=true`.

## Aplicativo Android

O app fica em `mobile/` (Capacitor 8). Ele **abre o chat publicado no servidor**, então toda melhoria no site chega ao app sem precisar reinstalar. Microfone (mensagens de voz), anexos e downloads funcionam dentro do app.

**Quem pode usar:** no **Painel do administrador > Aplicativo**, ligue o app, publique o arquivo `.apk` e escolha "Todos os colaboradores" ou marque as pessoas. Quem foi liberado vê **Baixar app para celular** no menu do chat. Quem não foi liberado não baixa o APK e, se abrir um app recebido de outra pessoa, vê "Acesso pelo aplicativo não liberado".

**Gerar o APK** (requer JDK 21 e Android SDK com API 36):

```bash
cd mobile
npm ci
# Endereço do chat que o app vai abrir (precisa ser HTTPS). Sem a variável, usa o Render.
RUVOLO_SERVER_URL=https://chat.ruvolo.com.br JAVA_HOME=/caminho/do/jdk-21 node build-apk.js
```

O APK sai em `mobile/dist/`. Publique-o no painel. Para uma versão nova, aumente `versionCode` e `versionName` em `mobile/android/app/build.gradle`. Ao mudar o chat para outro endereço (ex.: o servidor interno), gere um APK novo com o novo `RUVOLO_SERVER_URL`.

**Chave de assinatura:** o Android só atualiza o app se a versão nova tiver a **mesma assinatura**. A chave fica **fora do repositório**, em `%USERPROFILE%/.ruvolo-android/` (`ruvolo-release.jks` e `keystore.properties`). Faça uma cópia de segurança dessas duas peças; se forem perdidas, cada pessoa terá de desinstalar e instalar o app de novo.

### Notificações no celular (estilo WhatsApp)

A partir da versão 1.1 o app recebe notificações de mensagens mesmo fechado, pelo Firebase Cloud Messaging (gratuito):
uma notificação por conversa, com nome, texto e número de mensagens novas; tocar abre a conversa. Não notifica quem
enviou, conversas silenciadas nem quem não tem o app liberado.

1. Em https://console.firebase.google.com crie um projeto e adicione um app **Android** com o pacote `br.com.ruvolo.chat`.
2. Baixe o `google-services.json` e salve em `~/.ruvolo-android/google-services.json` (fora do repositório). O `build-apk.js` usa esse arquivo.
3. Em *Configurações do projeto > Contas de serviço*, gere uma chave privada (JSON) e coloque o conteúdo na variável
   `FIREBASE_SERVICE_ACCOUNT` do servidor (o JSON puro ou em base64). Sem ela, o chat funciona normalmente, só sem notificações.

Quem está com uma versão antiga do app vê o aviso "Nova versão do aplicativo" ao abrir, com o botão para atualizar.

Ainda não incluído: versão para iPhone (exige Mac e conta de desenvolvedor Apple).

## Estrutura

```
prisma/
  schema.prisma   modelos do banco (usuários, conversas, membros, mensagens, anexos)
  migrations/     histórico de migrações SQL
server/
  index.js        servidor HTTP, segurança, health checks e encerramento gracioso
  config.js       variáveis de ambiente
  db.js           cliente Prisma
  chat.js         regras de negócio (usuários, conversas, mensagens, leitura)
  storage.js      armazenamento de arquivos (Cloudinary ou PostgreSQL) + compressão com sharp
  routes.js       API REST
  realtime.js     eventos em tempo real (mensagens, digitando, presença, leitura)
  auth.js         sessão e autenticação
  seed.js         dados iniciais
public/           interface (HTML, CSS, JS e imagens)
test/             testes automatizados
render.yaml       infraestrutura no Render
```
