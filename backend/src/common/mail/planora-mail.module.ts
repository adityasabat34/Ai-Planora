import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { FileMailTransport, MailModule, SmtpTransport, type MailModuleOptions } from '@nestjs/mail';

function mailOptions(config: ConfigService): MailModuleOptions {
  const production = config.get('NODE_ENV') === 'production';
  const smtpUrl = config.get<string>('SMTP_URL')?.trim();
  const from = config.get<string>('MAIL_FROM')?.trim();
  if (production && (!smtpUrl || !from)) throw new Error('Set SMTP_URL and MAIL_FROM to send Planora email in production');
  return {
    from: from || 'Planora <invites@planora.test>',
    transport: smtpUrl ? new SmtpTransport({ url: smtpUrl }) : new FileMailTransport({ directory: 'var/mail', log: false }),
  };
}

@Module({
  imports: [
    MailModule.forRootAsync({ imports: [ConfigModule], inject: [ConfigService], useFactory: mailOptions, isGlobal: false }),
  ],
  exports: [MailModule],
})
export class PlanoraMailModule {}
