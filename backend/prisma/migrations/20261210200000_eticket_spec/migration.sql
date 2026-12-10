-- E-ticket specification (Samuel, 2026-12-10): ticket content,
-- verification/reissue, secure PNR lookup support data.
ALTER TYPE "NotificationEvent" ADD VALUE IF NOT EXISTS 'TICKET_REISSUED';
ALTER TYPE "NotificationEvent" ADD VALUE IF NOT EXISTS 'BOARDING_PASS_ISSUED';

ALTER TABLE "Booking"
  ADD COLUMN IF NOT EXISTS "channel" TEXT NOT NULL DEFAULT 'WEB',
  ADD COLUMN IF NOT EXISTS "baseFareAmount" DECIMAL(10,2),
  ADD COLUMN IF NOT EXISTS "taxAmount" DECIMAL(10,2),
  ADD COLUMN IF NOT EXISTS "serviceChargeAmount" DECIMAL(10,2),
  ADD COLUMN IF NOT EXISTS "emergencyContactName" TEXT,
  ADD COLUMN IF NOT EXISTS "emergencyContactPhone" TEXT;

ALTER TABLE "BookingPassenger"
  ADD COLUMN IF NOT EXISTS "gender" TEXT,
  ADD COLUMN IF NOT EXISTS "nationality" TEXT,
  ADD COLUMN IF NOT EXISTS "passportNumber" TEXT,
  ADD COLUMN IF NOT EXISTS "frequentFlyerNumber" TEXT,
  ADD COLUMN IF NOT EXISTS "specialAssistance" TEXT;

ALTER TABLE "Ticket"
  ADD COLUMN IF NOT EXISTS "version" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS "verificationId" TEXT,
  ADD COLUMN IF NOT EXISTS "reissuedAt" TIMESTAMP(3);
UPDATE "Ticket" SET "verificationId" = gen_random_uuid()::text WHERE "verificationId" IS NULL;
ALTER TABLE "Ticket" ALTER COLUMN "verificationId" SET NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "Ticket_verificationId_key" ON "Ticket"("verificationId");

ALTER TABLE "BoardingPass"
  ADD COLUMN IF NOT EXISTS "boardingGroup" TEXT;

ALTER TABLE "Notification"
  ADD COLUMN IF NOT EXISTS "recipientPhone" TEXT,
  ADD COLUMN IF NOT EXISTS "ticketId" TEXT;
CREATE INDEX IF NOT EXISTS "Notification_ticketId_idx" ON "Notification"("ticketId");
