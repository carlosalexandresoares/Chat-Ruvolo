# Ruvolo • Conexão Interna

Chat corporativo interno (no estilo WhatsApp) para os colaboradores da Ruvolo trocarem mensagens, arquivos e informações em tempo real.

## Funcionalidades

- **Login e cadastro** com sessão segura (cookie httpOnly + JWT, senhas com bcrypt). O cadastro pode ser restrito ao domínio de e-mail da empresa.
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
- **Chamada de vídeo** opcional, integrada a um servidor de reuniões da empresa (ex.: Jitsi).

## Tecnologias

| Camada    | Tecnologia                                                      |
|-----------|-----------------------------------------------------------------|
| Servidor  | Node.js (≥ 22.13), Express, Socket.IO                           |
| Banco     | SQLite nativo do Node (`node:sqlite`), sem instalação extra     |
| Interface | HTML, CSS e JavaScript puros (sem etapa de build)               |

## Como executar

```bash
npm install
npm start
```

Acesse **http://localhost:3000**. Outros computadores da rede usam o endereço exibido no terminal (ex.: `http://192.168.0.10:3000`).

### Dados de demonstração

Na primeira execução, o sistema cria colaboradores e conversas de exemplo (como no protótipo do Figma). Todos usam a senha **`ruvolo123`**:

| Usuário        | E-mail               |
|----------------|----------------------|
| Alex Santos    | alex@ruvolo.com      |
| Marina Costa   | marina@ruvolo.com    |
| Felipe Mendes  | felipe@ruvolo.com    |
| Carlos Oliveira| carlos@ruvolo.com    |

> Para testar o tempo real, abra uma janela normal com o Alex e uma janela anônima com a Marina.

## Colocando em produção

1. Copie `.env.example` para `.env` e ajuste:
   - `SEED_DEMO=false` para começar sem dados de exemplo (é criada apenas a conta `ADMIN_EMAIL` / `ADMIN_PASSWORD`).
   - `ALLOWED_EMAIL_DOMAIN=ruvolo.com.br` para aceitar apenas e-mails da empresa.
   - `JWT_SECRET` com um valor longo e aleatório.
   - `VIDEO_CALL_BASE_URL` com a URL do servidor de reuniões, se houver.
2. Para recomeçar do zero, apague a pasta `data/`. Ela guarda o banco e os arquivos enviados.
3. **Backup:** basta copiar a pasta `data/`.
4. **HTTPS (recomendado):** coloque o sistema atrás de um proxy reverso (nginx, IIS, Caddy) com certificado e defina `COOKIE_SECURE=true` e `TRUST_PROXY=true`. As notificações da área de trabalho só funcionam em HTTPS ou em `localhost`.
5. Para manter o serviço sempre ativo no Windows, use um gerenciador como [PM2](https://pm2.keymetrics.io/) ou NSSM.

## Estrutura

```
server/
  index.js      inicialização do servidor HTTP + segurança
  config.js     variáveis de ambiente
  db.js         esquema do banco SQLite
  chat.js       regras de negócio (usuários, conversas, mensagens, leitura)
  routes.js     API REST
  realtime.js   eventos em tempo real (mensagens, digitando, presença, leitura)
  auth.js       sessão e autenticação
  seed.js       dados de demonstração
public/
  index.html    estrutura da interface
  css/styles.css
  js/app.js     lógica da interface
  js/api.js     comunicação com a API
  js/utils.js   formatação de datas, textos etc.
  js/icons.js   ícones
  img/          logotipo e imagem da empresa (substitua img/company.svg por uma foto real)
```
