import { Badge } from '@/components/ui/badge';
import type { Citation } from '@/lib/types';

/** One source behind an answer. Phase 4 makes it open the cited passage. */
export function CitationChip({ citation }: { citation: Citation }) {
  return (
    <Badge variant="outline" className="max-w-full gap-1 font-normal">
      <span className="font-medium">[{citation.n}]</span>
      <span className="truncate">{citation.documentTitle}</span>
      <span className="text-muted-foreground">
        v{citation.versionNo} · p.{citation.page}
      </span>
    </Badge>
  );
}
