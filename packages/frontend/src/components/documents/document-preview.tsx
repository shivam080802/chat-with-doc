'use client';

import { useEffect, useState } from 'react';
import { OpenOriginalButton } from '@/components/documents/open-original-button';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useDocumentFile, useDocumentPreview } from '@/features/documents/hooks';
import { ApiError } from '@/lib/api';
import type { PreviewBlock, PreviewSection } from '@/lib/types';
import { cn } from '@/lib/utils';

/** Rows of one table drawn at first; big sheets grow on request so the page stays fast. */
const TABLE_ROWS_STEP = 200;

const VIEWER = 'h-[75vh] w-full rounded-lg border';

function errorText(error: unknown): string {
  if (error instanceof ApiError && (error.status === 422 || error.status === 503)) {
    return error.message;
  }
  return 'Could not load the preview.';
}

function Failure({
  message,
  documentId,
  versionId,
  onRetry,
}: {
  message: string;
  documentId: string;
  versionId: string;
  onRetry?: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-lg border p-4 text-sm" role="alert">
      <span className="flex-1">{message}</span>
      {onRetry ? (
        <Button variant="outline" size="sm" onClick={onRetry}>
          Try again
        </Button>
      ) : null}
      <OpenOriginalButton documentId={documentId} versionId={versionId} />
    </div>
  );
}

/** A PDF in the browser's own viewer, from bytes the API streams (blob URL, same origin). */
function FileViewer({
  documentId,
  versionId,
  title,
}: {
  documentId: string;
  versionId: string;
  title: string;
}) {
  const file = useDocumentFile(documentId, versionId, true);
  const [url, setUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!file.data) return;
    const objectUrl = URL.createObjectURL(new Blob([file.data], { type: 'application/pdf' }));
    setUrl(objectUrl);
    return () => {
      URL.revokeObjectURL(objectUrl);
      setUrl(null);
    };
  }, [file.data]);

  if (file.isError) {
    return (
      <Failure
        message={errorText(file.error)}
        documentId={documentId}
        versionId={versionId}
        onRetry={() => void file.refetch()}
      />
    );
  }
  if (!url) return <Skeleton className={VIEWER} aria-label="Loading preview" />;
  return <iframe src={url} title={`Preview of ${title}`} className={cn(VIEWER, 'bg-muted')} />;
}

function HeadingBlock({ level, text }: { level: number; text: string }) {
  const size =
    level <= 1
      ? 'text-xl font-semibold'
      : level === 2
        ? 'text-lg font-semibold'
        : level === 3
          ? 'text-base font-semibold'
          : 'text-sm font-semibold';
  // The page owns h1/h2; document headings sit below them in the outline.
  return (
    <p role="heading" aria-level={Math.min(level + 2, 6)} className={cn(size, 'pt-2')}>
      {text}
    </p>
  );
}

function TableBlock({ block }: { block: Extract<PreviewBlock, { kind: 'table' }> }) {
  const [shown, setShown] = useState(TABLE_ROWS_STEP);
  const rows = block.rows.slice(0, shown);
  return (
    <div className="space-y-2">
      {block.caption ? <p className="text-sm font-medium">{block.caption}</p> : null}
      <div className="overflow-x-auto rounded-md border">
        <table className="w-full border-collapse text-xs">
          {block.header.length ? (
            <thead className="bg-muted/50">
              {block.header.map((row, r) => (
                <tr key={r}>
                  {row.map((cell, c) => (
                    <th key={c} className="border px-2 py-1 text-left font-medium">
                      {cell}
                    </th>
                  ))}
                </tr>
              ))}
            </thead>
          ) : null}
          <tbody>
            {rows.map((row, r) => (
              <tr key={r}>
                {row.map((cell, c) => (
                  <td key={c} className="border px-2 py-1 align-top whitespace-pre-wrap">
                    {cell}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {block.rows.length > shown ? (
        <Button
          variant="outline"
          size="sm"
          onClick={() => setShown((n) => n + TABLE_ROWS_STEP * 5)}
        >
          Show more rows ({shown} of {block.rows.length})
        </Button>
      ) : null}
    </div>
  );
}

function Block({ block }: { block: PreviewBlock }) {
  switch (block.kind) {
    case 'heading':
      return <HeadingBlock level={block.level} text={block.text} />;
    case 'paragraph':
      return <p className="text-sm leading-relaxed whitespace-pre-wrap">{block.text}</p>;
    case 'list': {
      const List = block.ordered ? 'ol' : 'ul';
      return (
        <List
          className={cn(
            'space-y-1 pl-6 text-sm leading-relaxed',
            block.ordered ? 'list-decimal' : 'list-disc',
          )}
        >
          {block.items.map((item, i) => (
            <li key={i} className="whitespace-pre-wrap">
              {item}
            </li>
          ))}
        </List>
      );
    }
    case 'table':
      return <TableBlock block={block} />;
    case 'code':
      return (
        <pre className="overflow-x-auto rounded-md bg-muted p-3 text-xs">
          <code>{block.text}</code>
        </pre>
      );
  }
}

/** Sheet switcher for workbooks: a keyboard-friendly tab list. */
function SheetTabs({
  sections,
  active,
  onSelect,
}: {
  sections: PreviewSection[];
  active: number;
  onSelect: (index: number) => void;
}) {
  return (
    <div role="tablist" aria-label="Sheets" className="flex flex-wrap gap-1 border-b pb-2">
      {sections.map((section, i) => (
        <Button
          key={i}
          role="tab"
          id={`sheet-tab-${i}`}
          aria-selected={i === active}
          aria-controls="sheet-panel"
          variant={i === active ? 'secondary' : 'ghost'}
          size="sm"
          onClick={() => onSelect(i)}
        >
          {section.name ?? `Sheet ${i + 1}`}
        </Button>
      ))}
    </div>
  );
}

function ReadingView({ sections, truncated }: { sections: PreviewSection[]; truncated: boolean }) {
  const [active, setActive] = useState(0);
  // Tabs only for workbooks with several sheets; a CSV or one-sheet file reads straight through.
  const tabs = sections.length > 1;
  const section = sections[Math.min(active, sections.length - 1)];
  const empty = !section || section.blocks.length === 0;

  return (
    <div className="space-y-3">
      {tabs ? <SheetTabs sections={sections} active={active} onSelect={setActive} /> : null}
      <div
        {...(tabs
          ? { role: 'tabpanel', id: 'sheet-panel', 'aria-labelledby': `sheet-tab-${active}` }
          : {})}
        key={active}
        className="max-h-[75vh] space-y-3 overflow-y-auto rounded-lg border p-4 sm:p-6"
      >
        {empty ? (
          <p className="text-center text-sm text-muted-foreground">There is no text to show.</p>
        ) : (
          section.blocks.map((block, i) => <Block key={i} block={block} />)
        )}
      </div>
      {truncated ? (
        <p className="text-sm text-muted-foreground" role="status">
          This document is long, so the preview stops early. Open the original to see the rest.
        </p>
      ) : null}
    </div>
  );
}

/**
 * The whole document inside the app: PDFs in the browser's own viewer, other formats as a
 * reading view (headings, lists, tables, sheets) built by the parser search uses. Text only.
 */
export function DocumentPreview({
  documentId,
  versionId,
  title,
}: {
  documentId: string;
  versionId: string;
  title: string;
}) {
  const preview = useDocumentPreview(documentId, versionId);

  if (preview.isPending) {
    return <Skeleton className={VIEWER} aria-label="Loading preview" />;
  }
  if (preview.isError) {
    const permanent = preview.error instanceof ApiError && preview.error.status === 422;
    return (
      <Failure
        message={errorText(preview.error)}
        documentId={documentId}
        versionId={versionId}
        onRetry={permanent ? undefined : () => void preview.refetch()}
      />
    );
  }
  if (preview.data.mode === 'file') {
    return <FileViewer documentId={documentId} versionId={versionId} title={title} />;
  }
  return (
    <ReadingView
      key={versionId}
      sections={preview.data.sections}
      truncated={preview.data.truncated}
    />
  );
}
