ALTER TABLE "Customer" ADD COLUMN "demoAccount" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Parcel" ADD COLUMN "storageLocation" TEXT, ADD COLUMN "handover" JSONB;

ALTER TABLE "Notification" DROP CONSTRAINT "Notification_packageId_fkey";
ALTER TABLE "Notification" ALTER COLUMN "packageId" DROP NOT NULL,
  ALTER COLUMN "preAlertId" DROP NOT NULL, ALTER COLUMN "shippingMethod" DROP NOT NULL;
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_packageId_fkey"
  FOREIGN KEY ("packageId") REFERENCES "Parcel"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "PasswordReset" (
  "tokenHash" TEXT NOT NULL, "userId" TEXT NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL, "issuedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PasswordReset_pkey" PRIMARY KEY ("tokenHash"),
  CONSTRAINT "PasswordReset_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "PasswordReset_userId_key" ON "PasswordReset"("userId");

CREATE TABLE "StaffNote" (
  "id" TEXT NOT NULL, "customerId" TEXT NOT NULL, "authorId" TEXT NOT NULL, "text" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "StaffNote_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "StaffNote_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "StaffNote_customerId_createdAt_idx" ON "StaffNote"("customerId", "createdAt");

CREATE TABLE "CustomerActivity" (
  "id" TEXT NOT NULL, "customerId" TEXT NOT NULL, "actorId" TEXT, "action" TEXT NOT NULL, "details" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "CustomerActivity_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "CustomerActivity_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "CustomerActivity_customerId_createdAt_idx" ON "CustomerActivity"("customerId", "createdAt");

CREATE TABLE "PrivateFile" (
  "id" TEXT NOT NULL, "customerId" TEXT NOT NULL, "packageId" TEXT, "category" TEXT NOT NULL,
  "name" TEXT NOT NULL, "contentType" TEXT NOT NULL, "size" INTEGER NOT NULL, "data" BYTEA NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PrivateFile_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "PrivateFile_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "PrivateFile_packageId_fkey" FOREIGN KEY ("packageId") REFERENCES "Parcel"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE INDEX "PrivateFile_customerId_category_idx" ON "PrivateFile"("customerId", "category");
CREATE INDEX "PrivateFile_packageId_idx" ON "PrivateFile"("packageId");
