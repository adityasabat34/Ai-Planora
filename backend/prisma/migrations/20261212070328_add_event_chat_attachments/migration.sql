-- CreateTable
CREATE TABLE "EventChatAttachment" (
    "id" UUID NOT NULL,
    "messageId" UUID NOT NULL,
    "objectKey" TEXT NOT NULL,
    "fileName" VARCHAR(255) NOT NULL,
    "contentType" VARCHAR(127) NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "uploadedAt" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "EventChatAttachment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "EventChatAttachment_objectKey_key" ON "EventChatAttachment"("objectKey");

-- CreateIndex
CREATE INDEX "EventChatAttachment_messageId_idx" ON "EventChatAttachment"("messageId");

-- AddForeignKey
ALTER TABLE "EventChatAttachment" ADD CONSTRAINT "EventChatAttachment_messageId_fkey" FOREIGN KEY ("messageId") REFERENCES "EventChatMessage"("id") ON DELETE CASCADE ON UPDATE CASCADE;
