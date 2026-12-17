import { Test } from '@nestjs/testing';
import { PrismaService } from '../src/database/prisma.service.js';
import { EventChatReceiptsRepository } from '../src/events/event-chat/event-chat-receipts.repository.js';

describe('Event chat receipt updates', () => {
  const eventId = 'event';
  const messageId = 'message';
  const senderId = 'sender';
  const recipientId = 'recipient';
  const deliveredAt = new Date('2026-12-11T10:00:00Z');
  const readAt = new Date('2026-12-11T10:01:00Z');
  const recipients = { findUnique: vi.fn(), update: vi.fn(), findFirst: vi.fn() };
  const tx = { $queryRaw: vi.fn(), event: { findUnique: vi.fn() }, eventChatMessageRecipient: recipients };
  let repository: EventChatReceiptsRepository;

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      providers: [EventChatReceiptsRepository, {
        provide: PrismaService,
        useValue: { $transaction: <T>(work: (client: typeof tx) => Promise<T>) => work(tx) },
      }],
    }).compile();
    repository = module.get(EventChatReceiptsRepository);
  });

  beforeEach(() => {
    vi.resetAllMocks();
    tx.$queryRaw.mockResolvedValueOnce([{ id: eventId }])
      .mockResolvedValueOnce([{ id: messageId, senderId, hasText: true }]);
    tx.event.findUnique.mockResolvedValue({ id: eventId });
    recipients.findUnique.mockResolvedValue({ deliveredAt: null, readAt: null });
    recipients.findFirst.mockResolvedValue(null);
  });

  it('announces individual delivery while another recipient is still pending', async () => {
    recipients.findFirst.mockResolvedValue({ recipientId: 'other' });
    const result = await repository.acknowledge(eventId, messageId, recipientId, 'delivery');
    expect(result?.firstRead).toBe(false);
    expect(result?.senderUpdate).toEqual({
      eventId, messageId, senderId, recipientId, firstDelivery: true, completedDelivery: false,
    });
    expect(recipients.findFirst).toHaveBeenCalledExactlyOnceWith({
      where: { messageId, deliveredAt: null }, select: { recipientId: true },
    });
  });

  it('records both timestamps together when a read completes delivery', async () => {
    const result = await repository.acknowledge(eventId, messageId, recipientId, 'read');
    expect(result?.deliveredAt).toBeInstanceOf(Date);
    expect(result?.readAt).toEqual(result?.deliveredAt);
    expect(result?.firstRead).toBe(true);
    expect(result?.unreadCountChanged).toBe(true);
    expect(result?.senderUpdate).toMatchObject({ firstDelivery: true, completedDelivery: true });
  });

  it('preserves the earlier delivery time and skips the pending-recipient lookup for a later read', async () => {
    recipients.findUnique.mockResolvedValue({ deliveredAt, readAt: null });
    const result = await repository.acknowledge(eventId, messageId, recipientId, 'read');
    expect(result?.deliveredAt).toEqual(deliveredAt);
    expect(result?.firstRead).toBe(true);
    expect(result?.senderUpdate).toMatchObject({ firstDelivery: false, completedDelivery: false });
    expect(recipients.update).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ data: { readAt: expect.any(Date) } }));
    expect(recipients.findFirst).not.toHaveBeenCalled();
  });

  it.each(['delivery', 'read'] as const)('returns the saved %s on retry without another write or broadcast', async kind => {
    recipients.findUnique.mockResolvedValue({ deliveredAt, readAt });
    expect(await repository.acknowledge(eventId, messageId, recipientId, kind)).toEqual({
      deliveredAt, readAt, firstRead: false, unreadCountChanged: false, senderUpdate: null,
    });
    expect(recipients.update).not.toHaveBeenCalled();
    expect(tx.event.findUnique).not.toHaveBeenCalled();
    expect(recipients.findFirst).not.toHaveBeenCalled();
  });
});
