import prismaPkg from '@prisma/client';
import './config.js';

const { PrismaClient } = prismaPkg;

export const prisma = new PrismaClient({
  log: process.env.NODE_ENV === 'production' ? ['error'] : ['warn', 'error'],
});
