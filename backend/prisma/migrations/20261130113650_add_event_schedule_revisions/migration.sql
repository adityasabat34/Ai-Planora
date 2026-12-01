-- CreateTable
CREATE TABLE "EventScheduleRevision" (
    "eventId" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "startTime" TIMESTAMPTZ NOT NULL,
    "endTime" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "EventScheduleRevision_pkey" PRIMARY KEY ("eventId","version")
);

-- AddForeignKey
ALTER TABLE "EventScheduleRevision" ADD CONSTRAINT "EventScheduleRevision_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;
