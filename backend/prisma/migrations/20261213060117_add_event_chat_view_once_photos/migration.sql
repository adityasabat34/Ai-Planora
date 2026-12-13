/*
  Warnings:

  - A unique constraint covering the columns `[id,messageId]` on the table `EventChatAttachment` will be added. If there are existing duplicate values, this will fail.

*/
-- CreateTable
CREATE TABLE "EventChatViewOncePhoto" (
    "attachmentId" UUID NOT NULL,
    "messageId" UUID NOT NULL,
    "expiresAt" TIMESTAMPTZ NOT NULL,
    "objectDeletedAt" TIMESTAMPTZ,

    CONSTRAINT "EventChatViewOncePhoto_pkey" PRIMARY KEY ("attachmentId","messageId")
);

-- CreateTable
CREATE TABLE "EventChatViewOnceOpening" (
    "attachmentId" UUID NOT NULL,
    "messageId" UUID NOT NULL,
    "recipientId" UUID NOT NULL,
    "openedAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "seenAt" TIMESTAMPTZ,

    CONSTRAINT "EventChatViewOnceOpening_pkey" PRIMARY KEY ("attachmentId","recipientId")
);

-- CreateIndex
CREATE INDEX "EventChatViewOncePhoto_objectDeletedAt_expiresAt_attachment_idx" ON "EventChatViewOncePhoto"("objectDeletedAt", "expiresAt", "attachmentId");

-- CreateIndex
CREATE INDEX "EventChatViewOnceOpening_messageId_recipientId_idx" ON "EventChatViewOnceOpening"("messageId", "recipientId");

-- CreateIndex
CREATE UNIQUE INDEX "EventChatAttachment_id_messageId_key" ON "EventChatAttachment"("id", "messageId");

-- AddForeignKey
ALTER TABLE "EventChatViewOncePhoto" ADD CONSTRAINT "EventChatViewOncePhoto_attachmentId_messageId_fkey" FOREIGN KEY ("attachmentId", "messageId") REFERENCES "EventChatAttachment"("id", "messageId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EventChatViewOnceOpening" ADD CONSTRAINT "EventChatViewOnceOpening_attachmentId_messageId_fkey" FOREIGN KEY ("attachmentId", "messageId") REFERENCES "EventChatViewOncePhoto"("attachmentId", "messageId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EventChatViewOnceOpening" ADD CONSTRAINT "EventChatViewOnceOpening_messageId_recipientId_fkey" FOREIGN KEY ("messageId", "recipientId") REFERENCES "EventChatMessageRecipient"("messageId", "recipientId") ON DELETE CASCADE ON UPDATE CASCADE;
