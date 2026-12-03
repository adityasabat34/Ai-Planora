import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import { BullRegistrar, getQueueToken } from '@nestjs/bullmq';
import request from 'supertest';
import { App } from 'supertest/types.js';
import { AppModule } from './../src/app.module.js';
import { SchedulerRegistry } from '@nestjs/schedule';
import { NOTIFICATION_QUEUE } from '../src/outbox/outbox.constants.js';

describe('AppController (e2e)', () => {
  let app: INestApplication<App>;

  beforeEach(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(BullRegistrar)
      .useValue({})
      .overrideProvider(getQueueToken(NOTIFICATION_QUEUE))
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

  it('registers the event cleanup and outbox dispatch jobs', () => {
    const jobs = app.get(SchedulerRegistry).getCronJobs();
    expect([...jobs.keys()].sort()).toEqual(['expired-event-cleanup', 'outbox-dispatch']);
  });

  afterEach(async () => {
    await app.close();
  });
});
