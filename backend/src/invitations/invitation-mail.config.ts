import type { ConfigService } from '@nestjs/config';

export function invitationFrontendLink(config: ConfigService): URL {
  const link = new URL(config.getOrThrow<string>('FRONTEND_INVITATION_URL'));
  const allowHttp = config.get('NODE_ENV') !== 'production' && link.protocol === 'http:';
  if ((link.protocol !== 'https:' && !allowHttp) || link.username || link.password || link.hash) {
    throw new Error('FRONTEND_INVITATION_URL must be a web URL without credentials or a fragment and must use HTTPS in production');
  }
  return link;
}
