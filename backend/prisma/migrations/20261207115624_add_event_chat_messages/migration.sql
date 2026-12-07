-- CreateTable
CREATE TABLE "EventChatMessage" (
    "id" UUID NOT NULL,
    "eventId" UUID NOT NULL,
    "senderId" UUID NOT NULL,
    "text" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EventChatMessage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EventChatMessageRecipient" (
    "messageId" UUID NOT NULL,
    "recipientId" UUID NOT NULL,

    CONSTRAINT "EventChatMessageRecipient_pkey" PRIMARY KEY ("messageId","recipientId")
);

-- CreateIndex
CREATE INDEX "EventChatMessage_eventId_createdAt_id_idx" ON "EventChatMessage"("eventId", "createdAt", "id");

-- CreateIndex
CREATE INDEX "EventChatMessage_senderId_idx" ON "EventChatMessage"("senderId");

-- CreateIndex
CREATE INDEX "EventChatMessageRecipient_recipientId_idx" ON "EventChatMessageRecipient"("recipientId");

-- AddForeignKey
ALTER TABLE "EventChatMessage" ADD CONSTRAINT "EventChatMessage_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EventChatMessage" ADD CONSTRAINT "EventChatMessage_senderId_fkey" FOREIGN KEY ("senderId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EventChatMessageRecipient" ADD CONSTRAINT "EventChatMessageRecipient_messageId_fkey" FOREIGN KEY ("messageId") REFERENCES "EventChatMessage"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EventChatMessageRecipient" ADD CONSTRAINT "EventChatMessageRecipient_recipientId_fkey" FOREIGN KEY ("recipientId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
