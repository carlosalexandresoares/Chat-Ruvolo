import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { config } from './config.js';
import { db, tx } from './db.js';
import * as chat from './chat.js';

const minutesAgo = (min) => new Date(Date.now() - min * 60 * 1000).toISOString();

/** Gera um PDF simples e válido para a demonstração. */
function makePdf(title, lines) {
  const content = [`BT /F1 22 Tf 72 760 Td (${title}) Tj ET`, ...lines.map((l, i) => `BT /F1 12 Tf 72 ${715 - i * 22} Td (${l}) Tj ET`)].join('\n');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}\nendstream`,
  ];
  let out = '%PDF-1.4\n';
  const offsets = objects.map((obj, i) => {
    const offset = Buffer.byteLength(out, 'latin1');
    out += `${i + 1} 0 obj\n${obj}\nendobj\n`;
    return offset;
  });
  const xref = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  out += offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('');
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

function seedDemo() {
  const hash = bcrypt.hashSync('ruvolo123', 10);
  const people = [
    ['Alex Santos', 'alex@ruvolo.com', 'Comercial', '#2f5f73', 'admin'],
    ['Marina Costa', 'marina@ruvolo.com', 'Comercial', '#c3866a'],
    ['Felipe Mendes', 'felipe@ruvolo.com', 'Produção', '#5f7684'],
    ['Carlos Oliveira', 'carlos@ruvolo.com', 'Produção', '#6b8a64'],
    ['Juliana Rocha', 'juliana@ruvolo.com', 'Recursos Humanos', '#7b6f99'],
    ['Roberto Lima', 'roberto@ruvolo.com', 'Manutenção', '#5d7a72'],
    ['Patrícia Alves', 'patricia@ruvolo.com', 'Comercial', '#8f6a8a'],
    ['Bruno Ferreira', 'bruno@ruvolo.com', 'Comercial', '#4f7d6b'],
    ['Renata Souza', 'renata@ruvolo.com', 'Financeiro', '#9a6a4f'],
  ];
  const u = {};
  for (const [name, email, department, color, role] of people) {
    u[email.split('@')[0]] = chat.createUser({ name, email, passwordHash: hash, department, color, role: role || 'member' }).id;
  }

  const msg = (conversationId, senderId, body, min, extra = {}) =>
    chat.createMessage({ conversationId, senderId, body, createdAt: minutesAgo(min), ...extra });

  // Manutenção
  const manut = chat.createGroup({ name: 'Manutenção', color: '#5d7a72', creatorId: u.roberto, memberIds: [u.alex, u.felipe, u.carlos], createdAt: minutesAgo(60 * 24 * 10) });
  msg(manut, u.roberto, 'Pessoal, a ordem #284 da linha 2 está em andamento.', 60 * 24 * 3 + 40);
  msg(manut, u.roberto, 'Ordem #284 finalizada', 60 * 24 * 3);

  // Felipe (direta)
  const felipe = chat.findOrCreateDirect(u.alex, u.felipe).id;
  msg(felipe, u.felipe, 'Alex, você consegue revisar o cronograma de entregas de amanhã?', 60 * 24 + 20);
  msg(felipe, u.alex, 'Pode deixar comigo.', 60 * 24 + 5);

  // Recursos Humanos
  const rh = chat.createGroup({ name: 'Recursos Humanos', color: '#7b6f99', description: 'Comunicados oficiais do RH', creatorId: u.juliana, memberIds: [u.alex, u.marina, u.felipe, u.carlos, u.roberto, u.patricia, u.bruno, u.renata], createdAt: minutesAgo(60 * 24 * 20) });
  msg(rh, u.juliana, 'Comunicado: treinamento sexta-feira', 60 * 24 + 2);

  // Produção • Turno A
  const prod = chat.createGroup({ name: 'Produção • Turno A', color: '#6b8a64', creatorId: u.felipe, memberIds: [u.alex, u.carlos, u.roberto], createdAt: minutesAgo(60 * 24 * 15) });
  msg(prod, u.felipe, 'Bom dia, equipe! Lembrem do checklist de segurança antes de iniciar.', 130);
  const prodRead = msg(prod, u.alex, 'Bom dia! Obrigado pelo lembrete.', 125).id;
  msg(prod, u.carlos, 'Checklist concluído', 108);

  // Marina (direta)
  const marina = chat.findOrCreateDirect(u.alex, u.marina).id;
  msg(marina, u.alex, 'Marina, o cliente pediu uma atualização do prazo.', 95);
  msg(marina, u.marina, 'Perfeito, vou atualizar o cliente.', 84);

  // Equipe Comercial
  const com = chat.createGroup({ name: 'Equipe Comercial', color: '#2f6779', description: 'Alinhamentos do time comercial', creatorId: u.alex, memberIds: [u.marina, u.felipe, u.patricia, u.bruno, u.carlos, u.renata, u.juliana], createdAt: minutesAgo(60 * 24 * 30) });
  msg(com, u.marina, 'Bom dia, pessoal! O cliente aprovou a nova proposta para o projeto Horizonte.', 14);
  msg(com, u.felipe, 'Ótima notícia! Já posso alinhar os próximos passos com a produção.', 11);
  const comRead = msg(com, u.alex, 'Excelente! Marina, consegue compartilhar a versão final aqui?', 8).id;

  const pdf = makePdf('Proposta Projeto Horizonte - vFinal', [
    'Ruvolo Glass Company',
    'Documento de demonstracao gerado automaticamente.',
    'Status: aprovada pelo cliente.',
  ]);
  const stored = `${crypto.randomBytes(16).toString('hex')}.pdf`;
  fs.writeFileSync(path.join(config.uploadsDir, stored), pdf);
  const attachmentId = chat.createAttachment({ storedName: stored, originalName: 'Proposta_Horizonte_vFinal.pdf', mime: 'application/pdf', size: pdf.length, uploadedBy: u.marina });
  msg(com, u.marina, 'Claro! Segue a proposta aprovada.', 2, { type: 'file', attachmentId });
  msg(com, u.marina, 'A proposta foi aprovada!', 0.5);

  // Todos leram tudo, exceto Alex nas conversas com mensagens novas
  db.exec(`UPDATE conversation_members
              SET last_read_id = (SELECT COALESCE(MAX(id), 0) FROM messages WHERE conversation_id = conversation_members.conversation_id),
                  last_delivered_id = (SELECT COALESCE(MAX(id), 0) FROM messages WHERE conversation_id = conversation_members.conversation_id)`);
  const setRead = db.prepare('UPDATE conversation_members SET last_read_id = ? WHERE conversation_id = ? AND user_id = ?');
  setRead.run(comRead, com, u.alex);
  setRead.run(prodRead, prod, u.alex);
}

export function seedIfEmpty() {
  if (db.prepare('SELECT COUNT(*) AS n FROM users').get().n > 0) return;
  if (config.seedDemo) {
    tx(seedDemo);
    console.log('• Dados de demonstração criados. Entre com alex@ruvolo.com / ruvolo123');
  } else {
    const { name, email, password } = config.admin;
    chat.createUser({ name, email, password, role: 'admin', department: 'TI' });
    console.log(`• Conta administradora criada: ${email}`);
  }
}
