-- Ramal do colaborador (único) e duração das mensagens de voz. Somente adições.
ALTER TABLE "users" ADD COLUMN "extension" VARCHAR(10);
CREATE UNIQUE INDEX "users_extension_key" ON "users"("extension");

ALTER TABLE "attachments" ADD COLUMN "duration" INTEGER;
