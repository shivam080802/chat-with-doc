import type { EmailMessage } from '../../providers/email/types.js';

/** Plain-text and minimal HTML. `ttlMinutes` is shown so the user knows the link is short-lived. */
export function passwordResetEmail(to: string, link: string, ttlMinutes: number): EmailMessage {
  const text = [
    'We received a request to reset your password.',
    '',
    `Open this link to choose a new password (valid for ${ttlMinutes} minutes, single use):`,
    link,
    '',
    "If you didn't ask for this, you can ignore this email; your password stays the same.",
  ].join('\n');

  const html = `<p>We received a request to reset your password.</p>
<p><a href="${link}">Choose a new password</a> (valid for ${ttlMinutes} minutes, single use).</p>
<p>If you didn't ask for this, you can ignore this email; your password stays the same.</p>`;

  return { to, subject: 'Reset your password', text, html };
}
