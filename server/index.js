import http from 'node:http';
import os from 'node:os';
import express from 'express';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import { config } from './config.js';
import { prisma } from './db.js';
import { ping } from './chat.js';
import { seedIfEmpty } from './seed.js';
import { api, errorHandler } from './routes.js';
import { initRealtime, closeRealtime } from './realtime.js';
import { storageDriver } from './storage.js';

const app = express();
app.disable('x-powered-by');
if (config.trustProxy) app.set('trust proxy', 1);

// Health checks (usados pelo Render)
app.get('/healthz', (req, res) => res.json({ status: 'ok' }));
app.get('/readyz', async (req, res) => {
  try {
    await ping();
    res.json({ status: 'ready' });
  } catch {
    res.status(503).json({ status: 'unavailable' });
  }
});

app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
        fontSrc: ["'self'", 'https://fonts.gstatic.com', 'data:'],
        imgSrc: ["'self'", 'data:', 'blob:'],
        mediaSrc: ["'self'", 'blob:'],
        connectSrc: ["'self'", 'ws:', 'wss:'],
        frameSrc: ["'self'"],
        upgradeInsecureRequests: config.cookieSecure ? [] : null, // permite HTTP na rede interna
      },
    },
    crossOriginEmbedderPolicy: false,
    hsts: config.cookieSecure,
  }),
);
app.use(express.json({ limit: '1mb' }));
app.use(cookieParser());

app.use('/api', api);
app.use('/api', (req, res) => res.status(404).json({ error: 'Rota não encontrada.' }));
app.use(express.static(config.publicDir, { extensions: ['html'] }));
app.use(errorHandler);

const server = http.createServer(app);
initRealtime(server);

const [{ server_encoding: encoding }] = await prisma.$queryRaw`SHOW server_encoding`;
if (encoding !== 'UTF8') {
  console.warn(`• Atenção: o banco usa a codificação ${encoding}. Use UTF8 para aceitar emojis e todos os acentos.`);
}

await seedIfEmpty();

server.listen(config.port, config.host, () => {
  const addresses = Object.values(os.networkInterfaces())
    .flat()
    .filter((a) => a && a.family === 'IPv4' && !a.internal)
    .map((a) => `http://${a.address}:${config.port}`);
  console.log('\nRuvolo • Conexão Interna está no ar');
  console.log(`  Local:  http://localhost:${config.port}`);
  if (!config.isProduction) for (const addr of addresses) console.log(`  Rede:   ${addr}`);
  console.log(`  Banco:  PostgreSQL • Arquivos: ${storageDriver === 'CLOUDINARY' ? 'Cloudinary' : 'PostgreSQL'}\n`);
});

// Encerramento gracioso (deploys do Render enviam SIGTERM)
let closing = false;
async function shutdown(signal) {
  if (closing) return;
  closing = true;
  console.log(`\n${signal} recebido, encerrando…`);
  const force = setTimeout(() => process.exit(1), 10000).unref();
  await closeRealtime();
  await new Promise((resolve) => server.close(resolve));
  await prisma.$disconnect();
  clearTimeout(force);
  process.exit(0);
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
