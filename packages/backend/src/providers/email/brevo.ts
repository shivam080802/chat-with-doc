import type { EmailMessage, EmailSender } from './types.js';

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
      // Only Brevo's error code: the body can echo the recipient address.
      const code = await response
        .json()
        .then((body: unknown) => (body as { code?: unknown }).code)
        .catch(() => undefined);
      throw new Error(
        `Brevo rejected the email: HTTP ${response.status}${typeof code === 'string' ? ` (${code})` : ''}`,
      );
    }
  }
}

/** Accepts `name@example.com` or `Name <name@example.com>`. */
export function parseSender(value: string): { email: string; name?: string } {
  const match = /^\s*(.*?)\s*<([^<>\s]+@[^<>\s]+)>\s*$/.exec(value);
  if (match) {
    const name = match[1]!.replace(/^"|"$/g, '').trim();
    return name ? { email: match[2]!, name } : { email: match[2]! };
  }
  return { email: value.trim() };
}
