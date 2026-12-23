import { HttpException, HttpStatus, Injectable, Logger, OnModuleDestroy, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import { Redis } from 'ioredis';
import { createRedisQueueOptions } from '../../outbox/redis-queue.config.js';

const LOOKUP_BUDGET_KEY = 'planora:geoapify:lookups';

// Reserve each address lookup against the shared rolling 24-hour budget and one-second rate limit.
// Redis executes the complete check and reservation atomically, even with concurrent API requests.
export const LOOKUP_RESERVATION_SCRIPT = `
  local time = redis.call('TIME')
  local now = tonumber(time[1]) * 1000 + math.floor(tonumber(time[2]) / 1000)
  redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now - 86400000)
  if redis.call('ZCARD', KEYS[1]) >= tonumber(ARGV[1]) then return 0 end
  if redis.call('ZCOUNT', KEYS[1], '(' .. (now - 1000), '+inf') >= tonumber(ARGV[2]) then return -1 end
  redis.call('ZADD', KEYS[1], now, ARGV[3])
  redis.call('EXPIRE', KEYS[1], 86400)
  return 1
`;

@Injectable()
export class GeoapifyLookupBudgetService implements OnModuleDestroy {
  private readonly logger = new Logger(GeoapifyLookupBudgetService.name);
  private readonly dailyLimit: number;
  private redis?: Redis;

  constructor(private readonly config: ConfigService) {
    this.dailyLimit = Number(config.get<string>('GEOAPIFY_LOOKUP_DAILY_LIMIT') ?? '2500');
    if (!Number.isInteger(this.dailyLimit) || this.dailyLimit < 1 || this.dailyLimit > 3000) {
      throw new Error('GEOAPIFY_LOOKUP_DAILY_LIMIT must be an integer between 1 and 3000');
    }
  }

  async reserveLookup() {
    let result: unknown;
    try {
      result = await this.getRedis().eval(LOOKUP_RESERVATION_SCRIPT, 1, LOOKUP_BUDGET_KEY, this.dailyLimit, 5, randomUUID());
    } catch {
      throw new ServiceUnavailableException('Location search is temporarily unavailable');
    }
    if (result === 0) throw new HttpException('The location lookup budget is exhausted', HttpStatus.TOO_MANY_REQUESTS);
    if (result === -1) throw new HttpException('Too many location lookups. Try again shortly.', HttpStatus.TOO_MANY_REQUESTS);
    if (result !== 1) throw new ServiceUnavailableException('Location search is temporarily unavailable');
  }

  private getRedis() {
    if (!this.redis) {
      this.redis = new Redis({
        ...createRedisQueueOptions(this.config).connection,
        lazyConnect: true,
        enableOfflineQueue: true,
        maxRetriesPerRequest: 1,
        connectTimeout: 2000,
        commandTimeout: 3000,
      });
      this.redis.on('error', () => this.logger.warn('Location lookup budget Redis connection failed'));
    }
    return this.redis;
  }

  onModuleDestroy() {
    this.redis?.disconnect();
  }
}
