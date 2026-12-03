import type { ConfigService } from '@nestjs/config';

export function createRedisQueueOptions(config: ConfigService) {
  const port = Number(config.get<string>('REDIS_PORT') ?? '6379');
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error('REDIS_PORT must be an integer between 1 and 65535');
  }

  return {
    connection: {
      host: config.get<string>('REDIS_HOST')?.trim() || '127.0.0.1',
      port,
      // Publishing fails while Redis is offline. BullMQ configures retries for the worker's blocking connection.
      enableOfflineQueue: false,
    },
  };
}
