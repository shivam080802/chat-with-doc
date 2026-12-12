import { Fragment, type ReactNode } from 'react';

/**
 * Renders model output as a safe Markdown subset (paragraphs, headings, lists, tables, code,
 * bold, inline code) by building React elements: no HTML from the model is ever injected.
 * `[n]` markers become citation buttons through `renderCitation`.
 */

type Block =
  | { kind: 'p'; lines: string[] }
  | { kind: 'h'; text: string }
  | { kind: 'ul' | 'ol'; items: string[] }
  | { kind: 'table'; header: string[]; rows: string[][] }
  | { kind: 'code'; text: string };

const isRow = (line: string) => /^\s*\|.*\|\s*$/.test(line);
const isSeparator = (line: string) => /^\s*\|(\s*:?-{3,}:?\s*\|)+\s*$/.test(line);
const cells = (line: string) =>
  line
    .trim()
    .slice(1, -1)
    .split(/(?<!\\)\|/)
    .map((c) => c.trim().replace(/\\\|/g, '|'));
const BULLET = /^\s*[-*•]\s+/;
const NUMBERED = /^\s*\d+[.)]\s+/;

function parse(text: string): Block[] {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const blocks: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.trim()) {
      i++;
      continue;
    }
    if (line.trim().startsWith('```')) {
      const body: string[] = [];
      i++;
      while (i < lines.length && !lines[i]!.trim().startsWith('```')) body.push(lines[i++]!);
      i++;
      blocks.push({ kind: 'code', text: body.join('\n') });
      continue;
    }
    if (/^#{1,6}\s/.test(line)) {
      blocks.push({ kind: 'h', text: line.replace(/^#{1,6}\s+/, '') });
      i++;
      continue;
    }
    if (isRow(line) && i + 1 < lines.length && isSeparator(lines[i + 1]!)) {
      const header = cells(line);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && isRow(lines[i]!)) rows.push(cells(lines[i++]!));
      blocks.push({ kind: 'table', header, rows });
      continue;
    }
    if (BULLET.test(line) || NUMBERED.test(line)) {
      const kind = BULLET.test(line) ? 'ul' : 'ol';
      const pattern = kind === 'ul' ? BULLET : NUMBERED;
      const items: string[] = [];
      while (i < lines.length && lines[i]!.trim()) {
        const current = lines[i]!;
        if (pattern.test(current)) items.push(current.replace(pattern, ''));
        else if (items.length) items[items.length - 1] += ` ${current.trim()}`;
        i++;
      }
      blocks.push({ kind, items });
      continue;
    }
    const para: string[] = [];
    while (
      i < lines.length &&
      lines[i]!.trim() &&
      !/^#{1,6}\s/.test(lines[i]!) &&
      !lines[i]!.trim().startsWith('```') &&
      !(BULLET.test(lines[i]!) || NUMBERED.test(lines[i]!)) &&
      !(isRow(lines[i]!) && i + 1 < lines.length && isSeparator(lines[i + 1]!))
    ) {
      para.push(lines[i++]!);
    }
    blocks.push({ kind: 'p', lines: para });
  }
  return blocks;
}

function inline(text: string, renderCitation: (n: number) => ReactNode): ReactNode[] {
  return text
    .split(/(`[^`]+`|\*\*[^*]+\*\*|\[\d+\])/g)
    .filter(Boolean)
    .map((part, k) => {
      if (part.startsWith('`') && part.endsWith('`') && part.length > 1) {
        return (
          <code key={k} className="rounded bg-background/70 px-1 py-0.5 font-mono text-[0.85em]">
            {part.slice(1, -1)}
          </code>
        );
      }
      if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
        return <strong key={k}>{part.slice(2, -2)}</strong>;
      }
      const citation = /^\[(\d+)\]$/.exec(part);
      if (citation) return <Fragment key={k}>{renderCitation(Number(citation[1]))}</Fragment>;
      return <Fragment key={k}>{part}</Fragment>;
    });
}

export function AnswerContent({
  text,
  renderCitation,
}: {
  text: string;
  renderCitation: (n: number) => ReactNode;
}) {
  const blocks = parse(text);
  return (
    <div className="space-y-2 text-sm leading-relaxed">
      {blocks.map((block, k) => {
        switch (block.kind) {
          case 'h':
            return (
              <p key={k} className="font-semibold">
                {inline(block.text, renderCitation)}
              </p>
            );
          case 'ul':
          case 'ol': {
            const List = block.kind;
            return (
              <List
                key={k}
                className={`space-y-1 pl-5 ${block.kind === 'ul' ? 'list-disc' : 'list-decimal'}`}
              >
                {block.items.map((item, j) => (
                  <li key={j}>{inline(item, renderCitation)}</li>
                ))}
              </List>
            );
          }
          case 'table':
            return (
              <div key={k} className="overflow-x-auto">
                <table className="w-full border-collapse text-xs">
                  <thead>
                    <tr>
                      {block.header.map((cell, c) => (
                        <th key={c} className="border px-2 py-1 text-left font-medium">
                          {inline(cell, renderCitation)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {block.rows.map((row, r) => (
                      <tr key={r}>
                        {row.map((cell, c) => (
                          <td key={c} className="border px-2 py-1 align-top">
                            {inline(cell, renderCitation)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          case 'code':
            return (
              <pre key={k} className="overflow-x-auto rounded-md bg-background/70 p-2 text-xs">
                <code>{block.text}</code>
              </pre>
            );
          default:
            return (
              <p key={k} className="whitespace-pre-wrap">
                {inline(block.lines.join('\n'), renderCitation)}
              </p>
            );
        }
      })}
    </div>
  );
}
