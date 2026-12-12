export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  html?: string;
}

/**
 * Sends one email. Adapters (SMTP today) implement this; nothing else imports a mail library.
 * Implementations must not log message bodies: they contain one-time links.
 */
export interface EmailSender {
  send(message: EmailMessage): Promise<void>;
}

/** The provider refused the message for a reason a retry cannot fix (bad sender, bad key). */
export class EmailRejectedError extends Error {
  override readonly name = 'EmailRejectedError';
}
