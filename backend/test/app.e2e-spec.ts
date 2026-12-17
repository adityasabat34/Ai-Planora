import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import { BullRegistrar, getQueueToken } from '@nestjs/bullmq';
import request from 'supertest';
import { App } from 'supertest/types.js';
import { AppModule } from './../src/app.module.js';
import { SchedulerRegistry } from '@nestjs/schedule';
import { PrismaService } from '../src/database/prisma.service.js';
import { EventAlertsProcessor } from '../src/events/event-alerts/event-alerts.processor.js';
import { InvitationEmailProcessor } from '../src/invitations/invitation-email.processor.js';
import { EVENT_ALERT_QUEUE, INVITATION_EMAIL_QUEUE, NOTIFICATION_QUEUE, REMINDER_QUEUE } from '../src/outbox/outbox.constants.js';
import { RemindersProcessor } from '../src/reminders/reminders.processor.js';

describe('AppController (e2e)', () => {
  let app: INestApplication<App>;

  beforeEach(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(BullRegistrar)
      .useValue({})
      .overrideProvider(PrismaService)
      .useValue({
        outboxEvent: { findMany: vi.fn().mockResolvedValue([]) },
        event: { findMany: vi.fn().mockResolvedValue([]) },
      })
      .overrideProvider(getQueueToken(NOTIFICATION_QUEUE))
      .useValue({ add: vi.fn() })
      .overrideProvider(getQueueToken(INVITATION_EMAIL_QUEUE))
      .useValue({ add: vi.fn() })
      .overrideProvider(getQueueToken(EVENT_ALERT_QUEUE))
      .useValue({ add: vi.fn(), addBulk: vi.fn() })
      .overrideProvider(getQueueToken(REMINDER_QUEUE))
      .useValue({ add: vi.fn() })
      .compile();

    app = moduleFixture.createNestApplication();
    await app.init();
  });

  it('/ (GET)', () => {
    return request(app.getHttpServer())
      .get('/')
      .expect(200)
      .expect('Hello World!');
  });

  it('registers the cleanup and outbox dispatch jobs', () => {
    const jobs = app.get(SchedulerRegistry).getCronJobs();
    expect([...jobs.keys()].sort()).toEqual([
      'chat-attachment-cleanup', 'event-photo-cleanup', 'expired-event-cleanup', 'outbox-dispatch', 'view-once-photo-cleanup',
    ]);
  });

  it('wires the invitation email worker into the application', () => {
    expect(app.get(InvitationEmailProcessor)).toBeInstanceOf(InvitationEmailProcessor);
  });

  it('wires the event alert worker into the application', () => {
    expect(app.get(EventAlertsProcessor)).toBeInstanceOf(EventAlertsProcessor);
  });

  it('wires the reminder worker into the application', () => {
    expect(app.get(RemindersProcessor)).toBeInstanceOf(RemindersProcessor);
  });

  afterEach(async () => {
    await app.close();
  });
});
