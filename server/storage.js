import crypto from 'node:crypto';
import path from 'node:path';
import { Readable } from 'node:stream';
import sharp from 'sharp';
import cloudinaryPkg from 'cloudinary';
import { config } from './config.js';
import { prisma } from './db.js';

const cloudinary = cloudinaryPkg.v2;
const { cloudName, apiKey, apiSecret } = config.cloudinary;
export const cloudinaryEnabled = Boolean(cloudName && apiKey && apiSecret);
if (cloudinaryEnabled) cloudinary.config({ cloud_name: cloudName, api_key: apiKey, api_secret: apiSecret, secure: true });

export const storageDriver = cloudinaryEnabled ? 'CLOUDINARY' : 'DATABASE';

const COMPRESSIBLE = new Set(['jpeg', 'png', 'webp']);
const MAX_SIDE = 2048;

/**
 * Comprime fotos (JPEG/PNG/WebP estáticos) para WebP, como no chat-amino-2.
 * Outros arquivos são mantidos exatamente como foram enviados.
 */
export async function prepareFile({ buffer, name, mimeType }) {
  if (!/^image\//.test(mimeType)) return { buffer, name, mimeType };
  try {
    const image = sharp(buffer, { limitInputPixels: 40_000_000 });
    const meta = await image.metadata();
    if (!COMPRESSIBLE.has(meta.format) || (meta.pages || 1) > 1) return { buffer, name, mimeType };
    const output = await image
      .rotate()
      .resize({ width: MAX_SIDE, height: MAX_SIDE, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 82 })
      .toBuffer();
    if (output.length >= buffer.length) return { buffer, name, mimeType: `image/${meta.format}` };
    const base = path.basename(name, path.extname(name)) || 'imagem';
    return { buffer: output, name: `${base}.webp`, mimeType: 'image/webp' };
  } catch {
    return { buffer, name, mimeType }; // imagem inválida: guarda como arquivo comum
  }
}

function uploadToCloudinary(buffer) {
  const publicId = `ruvolo-chat/${crypto.randomUUID()}`;
  return new Promise((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(
      { resource_type: 'raw', type: 'authenticated', public_id: publicId, overwrite: false, unique_filename: false },
      (error, result) => {
        if (error) return reject(error);
        if (result.public_id !== publicId || result.bytes !== buffer.length) {
          return reject(new Error('O armazenamento retornou um arquivo inesperado.'));
        }
        resolve(publicId);
      },
    );
    stream.on('error', reject);
    stream.end(buffer);
  });
}

/** Salva o arquivo e cria o registro do anexo. */
export async function saveAttachment({ buffer, name, mimeType, duration = null, uploadedById }) {
  const prepared = await prepareFile({ buffer, name, mimeType });
  const base = { name: prepared.name.slice(0, 200), mimeType: prepared.mimeType.slice(0, 120), size: prepared.buffer.length, duration, uploadedById };
  if (cloudinaryEnabled) {
    const storageKey = await uploadToCloudinary(prepared.buffer);
    return prisma.attachment.create({ data: { ...base, storage: 'CLOUDINARY', storageKey } });
  }
  return prisma.attachment.create({ data: { ...base, storage: 'DATABASE', blob: { create: { data: prepared.buffer } } } });
}

/** Retorna um stream legível com o conteúdo do anexo. */
export async function openAttachment(attachment) {
  if (attachment.storage === 'DATABASE') {
    const blob = await prisma.attachmentBlob.findUnique({ where: { attachmentId: attachment.id } });
    if (!blob) return null;
    return Readable.from(Buffer.from(blob.data));
  }
  if (!cloudinaryEnabled) throw Object.assign(new Error('Armazenamento em nuvem não configurado neste servidor.'), { status: 503 });
  const url = cloudinary.url(attachment.storageKey, { resource_type: 'raw', type: 'authenticated', sign_url: true, secure: true });
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:' || parsed.hostname !== 'res.cloudinary.com') throw new Error('Endereço de arquivo inválido.');
  const response = await fetch(parsed, { redirect: 'error', signal: AbortSignal.timeout(30000) });
  if (!response.ok || !response.body) return null;
  return Readable.fromWeb(response.body);
}
