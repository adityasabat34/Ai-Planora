import { randomUUID } from 'node:crypto';
import { Redis } from 'ioredis';
import { LOOKUP_RESERVATION_SCRIPT } from '../src/events/event-venues/geoapify-lookup-budget.service.js';

describe.runIf(process.env.PLANORA_TEST_REDIS_PORT)('Geoapify lookup reservations with Redis', () => {
  let redis: Redis;
  let key: string;

  beforeAll(() => {
    redis = new Redis({ host: '127.0.0.1', port: Number(process.env.PLANORA_TEST_REDIS_PORT), maxRetriesPerRequest: 1 });
  });

  beforeEach(() => { key = `planora-test:geoapify:${randomUUID()}`; });
  afterEach(async () => { await redis.del(key); });
  afterAll(() => { redis?.disconnect(); });

  const reserve = (dailyLimit: number, rateLimit: number) =>
    redis.eval(LOOKUP_RESERVATION_SCRIPT, 1, key, dailyLimit, rateLimit, randomUUID());

  it('reserves no more than the shared limit with concurrent callers', async () => {
    const results = await Promise.all(Array.from({ length: 10 }, () => reserve(3, 5)));
    expect(results.filter(result => result === 1)).toHaveLength(3);
    expect(results.filter(result => result === 0)).toHaveLength(7);
    expect(await redis.zcard(key)).toBe(3);
  });

  it('rejects bursts beyond the per-second limit', async () => {
    const results = await Promise.all(Array.from({ length: 8 }, () => reserve(20, 5)));
    expect(results.filter(result => result === 1)).toHaveLength(5);
    expect(results.filter(result => result === -1)).toHaveLength(3);
  });

  it('releases reservations older than 24 hours', async () => {
    const [seconds, microseconds] = await redis.time();
    const now = Number(seconds) * 1000 + Math.floor(Number(microseconds) / 1000);
    await redis.zadd(key, now - 86_400_001, 'old-request');
    expect(await reserve(1, 5)).toBe(1);
    expect(await redis.zscore(key, 'old-request')).toBeNull();
  });
});
