import nodemailer, { type Transporter } from 'nodemailer';
import { env } from '../../config/env.js';
import { logger } from '../../lib/logger.js';
import type { EmailMessage, EmailSender } from './types.js';

/** Nodemailer over SMTP with TLS (Gmail: smtp.gmail.com:465 + an App Password). */
export class SmtpEmailSender implements EmailSender {
  private readonly transport: Transporter;
  private readonly from: string;

  constructor(options: {
    host: string;
    port: number;
    user: string;
    pass: string;
    from: string;
    secure?: boolean;
  }) {
    this.from = options.from;
    this.transport = nodemailer.createTransport({
      host: options.host,
      port: options.port,
      // 465 = implicit TLS; other ports (587) upgrade with STARTTLS.
      secure: options.secure ?? options.port === 465,
      auth: { user: options.user, pass: options.pass },
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 20_000,
    });
  }

  async send(message: EmailMessage): Promise<void> {
    await this.transport.sendMail({
      from: this.from,
      to: message.to,
      subject: message.subject,
      text: message.text,
      html: message.html,
    });
  }
}

/** Used when SMTP is not configured (local development): drops the email, logs no content. */
export class SkippedEmailSender implements EmailSender {
  async send(message: EmailMessage): Promise<void> {
    logger.warn(
      { recipientDomain: message.to.split('@')[1], subject: message.subject },
      'email skipped: SMTP is not configured',
    );
  }
}

export function createEmailSender(): EmailSender {
  if (!env.SMTP_USER || !env.SMTP_PASS) return new SkippedEmailSender();
  return new SmtpEmailSender({
    host: env.SMTP_HOST,
    port: env.SMTP_PORT,
    user: env.SMTP_USER,
    pass: env.SMTP_PASS,
    from: env.MAIL_FROM || env.SMTP_USER,
  });
}
