-- AlterEnum
ALTER TYPE "NotificationEventType" ADD VALUE 'EVENT_ALERT_DUE';

-- CreateTable
CREATE TABLE "EventAlert" (
    "id" UUID NOT NULL,
    "eventId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "offsetMinutes" INTEGER NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "lastDeliveredScheduleVersion" INTEGER,

    CONSTRAINT "EventAlert_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "EventAlert_userId_idx" ON "EventAlert"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "EventAlert_eventId_userId_key" ON "EventAlert"("eventId", "userId");

-- AddForeignKey
ALTER TABLE "EventAlert" ADD CONSTRAINT "EventAlert_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EventAlert" ADD CONSTRAINT "EventAlert_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
