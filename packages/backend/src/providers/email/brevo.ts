import { EmailRejectedError, type EmailMessage, type EmailSender } from './types.js';

const ENDPOINT = 'https://api.brevo.com/v3/smtp/email';
const TIMEOUT_MS = 15_000;

/**
 * Brevo's transactional email API over HTTPS. For hosts that block outbound SMTP ports (e.g.
 * free Render web services). The sender address must be verified in Brevo (Senders, Domains
 * & Dedicated IPs); a single verified address works without owning a domain.
 */
export class BrevoEmailSender implements EmailSender {
  constructor(
    private readonly options: { apiKey: string; from: { email: string; name?: string } },
  ) {}

  async send(message: EmailMessage): Promise<void> {
    let response: Response;
    try {
      response = await fetch(ENDPOINT, {
        method: 'POST',
        headers: {
          'api-key': this.options.apiKey,
          'content-type': 'application/json',
          accept: 'application/json',
        },
        body: JSON.stringify({
          sender: this.options.from,
          to: [{ email: message.to }],
          subject: message.subject,
          textContent: message.text,
          ...(message.html ? { htmlContent: message.html } : {}),
        }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (err) {
      throw new Error(`Brevo request failed: ${err instanceof Error ? err.name : 'unknown'}`);
    }
    if (!response.ok) {
      const body = (await response.json().catch(() => ({}))) as {
        code?: unknown;
        message?: unknown;
      };
      const code = typeof body.code === 'string' ? ` (${body.code})` : '';
      // Brevo's message says what is wrong (e.g. an unverified sender) but can quote addresses.
      const reason =
        typeof body.message === 'string'
          ? `: ${body.message.replace(EMAIL_ADDRESS, '[email]').slice(0, 300)}`
          : '';
      const error = `Brevo rejected the email: HTTP ${response.status}${code}${reason}`;
      // 429 and 5xx may pass on retry; other 4xx (bad sender, key or request) will not.
      const retryable = response.status === 429 || response.status >= 500;
      throw retryable ? new Error(error) : new EmailRejectedError(error);
    }
  }
}

const EMAIL_ADDRESS = /[^\s@<>"']+@[^\s@<>"']+/g;

/** Accepts `name@example.com` or `Name <name@example.com>`. */
export function parseSender(value: string): { email: string; name?: string } {
  const match = /^\s*(.*?)\s*<([^<>\s]+@[^<>\s]+)>\s*$/.exec(value);
  if (match) {
    const name = match[1]!.replace(/^"|"$/g, '').trim();
    return name ? { email: match[2]!, name } : { email: match[2]! };
  }
  return { email: value.trim() };
}
