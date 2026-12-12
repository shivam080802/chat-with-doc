import { versionFacts } from '@/components/documents/format';
import { OpenOriginalButton } from '@/components/documents/open-original-button';
import { StatusBadge } from '@/components/documents/status-badge';
import { Badge } from '@/components/ui/badge';
import type { DocumentVersion } from '@/lib/types';

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

/** Every version, newest first: which one answers come from, and what happened to the rest. */
export function VersionHistory({
  documentId,
  versions,
}: {
  documentId: string;
  versions: DocumentVersion[];
}) {
  const currentNo = versions.find((v) => v.isCurrent)?.versionNo ?? null;
  return (
    <section aria-labelledby="versions" className="space-y-3">
      <div>
        <h2 id="versions" className="text-lg font-semibold">
          Versions
        </h2>
        <p className="text-sm text-muted-foreground">
          Answers use the current version only. A new version takes over once it is processed.
        </p>
      </div>
      <ol className="divide-y rounded-xl border">
        {versions.map((v) => {
          const superseded =
            v.status === 'ready' && !v.isCurrent && currentNo !== null && v.versionNo < currentNo;
          return (
            <li key={v.id} className="flex flex-wrap items-start justify-between gap-3 p-4">
              <div className="min-w-0 space-y-1">
                <p className="flex flex-wrap items-center gap-2 text-sm">
                  <span className="font-medium">Version {v.versionNo}</span>
                  {v.isCurrent ? <Badge>Current</Badge> : null}
                  {superseded ? <Badge variant="secondary">Replaced</Badge> : null}
                  {v.status !== 'ready' ? <StatusBadge status={v.status} /> : null}
                </p>
                <p className="truncate text-xs text-muted-foreground">
                  {v.filename} · {versionFacts(v)} · {dateFormat.format(new Date(v.createdAt))}
                </p>
                {v.error ? (
                  <p className="text-xs text-destructive">
                    {v.error.message}
                    {currentNo !== null ? ' The current version is still used for answers.' : ''}
                  </p>
                ) : null}
              </div>
              <OpenOriginalButton documentId={documentId} versionId={v.id} label="Download" />
            </li>
          );
        })}
      </ol>
    </section>
  );
}
