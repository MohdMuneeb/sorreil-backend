-- CreateEnum
CREATE TYPE "AccountType" AS ENUM ('Personal', 'Business');

-- CreateEnum
CREATE TYPE "ShippingMethod" AS ENUM ('Air', 'Sea');

-- CreateEnum
CREATE TYPE "AccountStatus" AS ENUM ('ACTIVE', 'PENDING_VERIFICATION', 'SUSPENDED');

-- CreateTable
CREATE TABLE "Customer" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "mailboxId" TEXT NOT NULL,
    "accountType" "AccountType" NOT NULL,
    "phone" TEXT NOT NULL,
    "dateOfBirth" TEXT,
    "trn" TEXT,
    "businessName" TEXT,
    "businessRegistration" TEXT,
    "primaryContactName" TEXT,
    "primaryContactEmail" TEXT,
    "primaryContactPhone" TEXT,
    "businessEmail" TEXT,
    "businessPhone" TEXT,
    "billingContactName" TEXT,
    "billingContactEmail" TEXT,
    "website" TEXT,
    "documents" JSONB,
    "addressLine1" TEXT NOT NULL,
    "addressLine2" TEXT,
    "parish" TEXT NOT NULL,
    "branch" TEXT NOT NULL,
    "shippingMethod" "ShippingMethod" NOT NULL,
    "referralSource" TEXT,
    "referralCode" TEXT,
    "acceptedTerms" BOOLEAN NOT NULL,
    "status" "AccountStatus" NOT NULL DEFAULT 'PENDING_VERIFICATION',
    "registeredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Customer_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Customer_userId_key" ON "Customer"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "Customer_mailboxId_key" ON "Customer"("mailboxId");

-- AddForeignKey
ALTER TABLE "Customer" ADD CONSTRAINT "Customer_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
