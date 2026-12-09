import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import { config } from './config.js';
import { seedIfEmpty } from './seed.js';
import { api, errorHandler } from './routes.js';
import { initRealtime } from './realtime.js';

const app = express();
app.disable('x-powered-by');
if (config.trustProxy) app.set('trust proxy', 1);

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
        upgradeInsecureRequests: null, // permite uso via HTTP na rede interna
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
seedIfEmpty();

server.listen(config.port, config.host, () => {
  const addresses = Object.values(os.networkInterfaces())
    .flat()
    .filter((a) => a && a.family === 'IPv4' && !a.internal)
    .map((a) => `http://${a.address}:${config.port}`);
  console.log('\nRuvolo • Conexão Interna está no ar');
  console.log(`  Local:  http://localhost:${config.port}`);
  for (const addr of addresses) console.log(`  Rede:   ${addr}`);
  console.log(`  Dados:  ${path.relative(config.root, config.dataDir) || '.'}\n`);
});
