import { env } from '../../config/env.js';
import { logger } from '../../lib/logger.js';
import { BrevoEmailSender, parseSender } from './brevo.js';
import { SmtpEmailSender } from './smtp.js';
import type { EmailMessage, EmailSender } from './types.js';

/** Used when email is not configured (local development): drops the email, logs no content. */
export class SkippedEmailSender implements EmailSender {
  async send(message: EmailMessage): Promise<void> {
    logger.warn(
      { recipientDomain: message.to.split('@')[1], subject: message.subject },
      'email skipped: email is not configured',
    );
  }
}

/** Picks the adapter from `EMAIL_PROVIDER`. Production requires its settings (see env.ts). */
export function createEmailSender(): EmailSender {
  if (env.EMAIL_PROVIDER === 'brevo') {
    if (!env.BREVO_API_KEY || !env.MAIL_FROM) return new SkippedEmailSender();
    return new BrevoEmailSender({ apiKey: env.BREVO_API_KEY, from: parseSender(env.MAIL_FROM) });
  }
  if (!env.SMTP_USER || !env.SMTP_PASS) return new SkippedEmailSender();
  return new SmtpEmailSender({
    host: env.SMTP_HOST,
    port: env.SMTP_PORT,
    user: env.SMTP_USER,
    pass: env.SMTP_PASS,
    from: env.MAIL_FROM || env.SMTP_USER,
  });
}
