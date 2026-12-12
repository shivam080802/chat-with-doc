import { Badge } from '@/components/ui/badge';
import type { Chunk, ChunkKind } from '@/lib/types';

const isPipeRow = (line: string) => line.startsWith('|') && line.endsWith('|');
const isSeparator = (line: string) => /^\|(\s*-{3,}\s*\|)+$/.test(line);
const cells = (line: string) =>
  line
    .slice(1, -1)
    .split(/(?<!\\)\|/)
    .map((cell) => cell.trim().replace(/\\\|/g, '|'));

/** Renders a table chunk: pipe rows as a table, other lines (caption, record rows) as text. */
function TableText({ text }: { text: string }) {
  const lines = text.split('\n');
  const blocks: (
    { kind: 'text'; line: string } | { kind: 'table'; header: string[] | null; rows: string[][] }
  )[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (!isPipeRow(line)) {
      blocks.push({ kind: 'text', line });
      continue;
    }
    const tableLines: string[] = [];
    while (i < lines.length && isPipeRow(lines[i]!)) tableLines.push(lines[i++]!);
    i--;
    const hasHeader = tableLines.length > 1 && isSeparator(tableLines[1]!);
    blocks.push({
      kind: 'table',
      header: hasHeader ? cells(tableLines[0]!) : null,
      rows: tableLines.slice(hasHeader ? 2 : 0).map(cells),
    });
  }
  return (
    <div className="space-y-2">
      {blocks.map((block, k) =>
        block.kind === 'text' ? (
          <p key={k} className="text-sm whitespace-pre-wrap">
            {block.line}
          </p>
        ) : (
          <div key={k} className="overflow-x-auto">
            <table className="w-full border-collapse text-xs">
              {block.header ? (
                <thead>
                  <tr>
                    {block.header.map((cell, c) => (
                      <th key={c} className="border px-2 py-1 text-left font-medium">
                        {cell}
                      </th>
                    ))}
                  </tr>
                </thead>
              ) : null}
              <tbody>
                {block.rows.map((row, r) => (
                  <tr key={r}>
                    {row.map((cell, c) => (
                      <td key={c} className="border px-2 py-1 align-top">
                        {cell}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ),
      )}
    </div>
  );
}

function where(chunk: Chunk): string | null {
  if (chunk.pageStart) {
    return chunk.pageEnd && chunk.pageEnd !== chunk.pageStart
      ? `Pages ${chunk.pageStart}–${chunk.pageEnd}`
      : `Page ${chunk.pageStart}`;
  }
  const { sheet, rowStart, rowEnd } = chunk.location;
  if (sheet) return rowStart ? `${sheet}, rows ${rowStart}–${rowEnd ?? rowStart}` : sheet;
  return null;
}

/** A chunk's text by kind: tables as tables, code preformatted, the rest as text. */
export function ChunkText({ kind, text }: { kind: ChunkKind; text: string }) {
  if (kind === 'table') return <TableText text={text} />;
  if (kind === 'code')
    return <pre className="overflow-x-auto rounded bg-muted p-3 text-xs">{text}</pre>;
  return <p className="text-sm whitespace-pre-wrap">{text}</p>;
}

/** One chunk as it will be searched: section, location, kind and the exact text. */
export function ChunkCard({ chunk }: { chunk: Chunk }) {
  const location = where(chunk);
  return (
    <article className="space-y-2 rounded-lg border p-4" aria-label={`Chunk ${chunk.ordinal + 1}`}>
      <header className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <Badge variant="outline">{chunk.kind}</Badge>
        {chunk.sectionPath ? (
          <span className="font-medium text-foreground">{chunk.sectionPath}</span>
        ) : null}
        {location ? <span>{location}</span> : null}
        <span className="ml-auto">
          #{chunk.ordinal + 1} · {chunk.tokenCount} tokens
        </span>
      </header>
      <ChunkText kind={chunk.kind} text={chunk.text} />
    </article>
  );
}
