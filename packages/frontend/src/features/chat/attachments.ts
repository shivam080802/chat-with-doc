import type { DocumentSummary } from '@/lib/types';

export type AttachmentState = 'ready' | 'processing' | 'failed';

/**
 * Whether an attached document can be asked about: it has a current version (a newer
 * version still processing does not block, answers use the current one until it is ready).
 */
export function attachmentState(doc: DocumentSummary): AttachmentState {
  if (doc.currentVersion) return 'ready';
  return doc.latestVersion.status === 'failed' ? 'failed' : 'processing';
}

const quoted = (docs: DocumentSummary[]) => docs.map((d) => `“${d.title}”`).join(', ');

/** Why the chat cannot be asked yet, from its attached documents; null when it can. */
export function blockedReason(attached: DocumentSummary[]): string | null {
  const failed = attached.filter((d) => attachmentState(d) === 'failed');
  if (failed.length) {
    return `${quoted(failed)} could not be processed. Remove it from this chat to ask.`;
  }
  const processing = attached.filter((d) => attachmentState(d) === 'processing');
  if (processing.length) return `Waiting for ${quoted(processing)} to finish processing…`;
  return null;
}
