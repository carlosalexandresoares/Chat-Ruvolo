-- Aplicativo para celular: quem pode baixar e o pacote publicado. Somente adições.
ALTER TABLE "users" ADD COLUMN "appAccess" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "mobile_app" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "allowAll" BOOLEAN NOT NULL DEFAULT false,
    "versionName" VARCHAR(40),
    "fileSize" INTEGER,
    "sha256" VARCHAR(64),
    "apk" BYTEA,
    "uploadedAt" TIMESTAMP(3),
    "uploadedById" INTEGER,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "mobile_app_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "mobile_app_single_row" CHECK ("id" = 1)
);
