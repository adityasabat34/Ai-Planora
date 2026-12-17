-- CreateTable
CREATE TABLE "EventNoticeComment" (
    "id" UUID NOT NULL,
    "noticeId" UUID NOT NULL,
    "authorId" UUID NOT NULL,
    "body" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EventNoticeComment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "EventNoticeComment_noticeId_createdAt_id_idx" ON "EventNoticeComment"("noticeId", "createdAt", "id");

-- CreateIndex
CREATE INDEX "EventNoticeComment_authorId_idx" ON "EventNoticeComment"("authorId");

-- AddForeignKey
ALTER TABLE "EventNoticeComment" ADD CONSTRAINT "EventNoticeComment_noticeId_fkey" FOREIGN KEY ("noticeId") REFERENCES "EventNotice"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EventNoticeComment" ADD CONSTRAINT "EventNoticeComment_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
