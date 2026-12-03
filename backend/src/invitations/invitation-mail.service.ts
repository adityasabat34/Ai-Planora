import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Mailer } from '@nestjs/mail';
import { invitationFrontendLink } from './invitation-mail.config.js';

const EMAIL_SEND_TIMEOUT_MS = 60_000;

@Injectable()
export class InvitationMailService {
  constructor(
    private readonly mailer: Mailer,
    private readonly config: ConfigService,
  ) {}

  async deliver(id: string, to: string) {
    const link = invitationFrontendLink(this.config);
    await this.mailer.send({
      to,
      subject: 'You have a Planora invitation',
      text: `You have been invited to an event on Planora. Open this link and register or sign in with this email address to see the invitation in your inbox.\n\n${link.href}`,
      idempotencyKey: `invitation-${id}`,
      retry: false,
      signal: AbortSignal.timeout(EMAIL_SEND_TIMEOUT_MS),
    });
  }
}
