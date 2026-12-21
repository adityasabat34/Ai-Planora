import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module.js';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  const trustedProxies = process.env.TRUSTED_PROXY_CIDRS?.split(',').map(subnet => subnet.trim()).filter(Boolean);
  if (trustedProxies?.length) app.set('trust proxy', trustedProxies);
  app.enableShutdownHooks();
  await app.listen(process.env.PORT ?? 3000);
}
await bootstrap();
