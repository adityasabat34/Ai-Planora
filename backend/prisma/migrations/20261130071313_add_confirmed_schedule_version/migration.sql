BEGIN;

ALTER TABLE "EventMember" ADD COLUMN "confirmedScheduleVersion" INTEGER;

-- Existing attendees start out confirmed for the schedule in place at migration time.
UPDATE "EventMember" AS member
SET "confirmedScheduleVersion" = event."scheduleVersion"
FROM "Event" AS event
WHERE event."id" = member."eventId";

ALTER TABLE "EventMember" ALTER COLUMN "confirmedScheduleVersion" SET NOT NULL;

COMMIT;
