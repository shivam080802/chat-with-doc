import type { DocumentVersion } from '@/lib/types';

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** "12 pages · 48 chunks · 2.3 MB" for a version, skipping what is unknown. */
export function versionFacts(version: DocumentVersion): string {
  return [
    version.format.toUpperCase(),
    version.pageCount ? `${version.pageCount} page${version.pageCount === 1 ? '' : 's'}` : null,
    version.chunkCount !== null
      ? `${version.chunkCount} chunk${version.chunkCount === 1 ? '' : 's'}`
      : null,
    formatBytes(version.sizeBytes),
  ]
    .filter(Boolean)
    .join(' · ');
}
