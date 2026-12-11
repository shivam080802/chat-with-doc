import { DomUtils, parseDocument } from 'htmlparser2';
import type { ChildNode, Element } from 'domhandler';
import mammoth from 'mammoth';
import type { IngestionWarning } from '../../documents/document-version.entity.js';
import { normalizeInline } from '../text-normalize.js';
import type { Block, DocumentParser } from '../parsed-document.js';
import { ParseError } from '../parsed-document.js';
import { splitHeader, tidyGrid } from './table-utils.js';

const STYLE_MAP = [
  "p[style-name='Title'] => h1.doc-title:fresh",
  "p[style-name='Subtitle'] => p.doc-subtitle:fresh",
  "p[style-name='Heading 1'] => h1:fresh",
  "p[style-name='Heading 2'] => h2:fresh",
  "p[style-name='Heading 3'] => h3:fresh",
  "p[style-name='Heading 4'] => h4:fresh",
  "p[style-name='Heading 5'] => h5:fresh",
  "p[style-name='Heading 6'] => h6:fresh",
];

const isElement = (node: ChildNode): node is Element => node.type === 'tag';
const text = (node: ChildNode | ChildNode[]) => normalizeInline(DomUtils.textContent(node));

/** List items with nested lists flattened by indentation. */
function listItems(list: Element, depth = 0): string[] {
  const items: string[] = [];
  for (const li of list.children.filter(isElement).filter((e) => e.name === 'li')) {
    const own = li.children.filter((c) => !(isElement(c) && (c.name === 'ul' || c.name === 'ol')));
    const label = text(own);
    if (label) items.push(`${'  '.repeat(depth)}${label}`);
    for (const nested of li.children
      .filter(isElement)
      .filter((e) => e.name === 'ul' || e.name === 'ol')) {
      items.push(...listItems(nested, depth + 1));
    }
  }
  return items;
}

/** Table → grid with colspan/rowspan expanded so every row has the same columns. */
function tableGrid(table: Element): { grid: string[][]; headerRows: number } {
  const rows = DomUtils.getElementsByTagName('tr', table, true);
  const grid: string[][] = [];
  const pending: { col: number; value: string; left: number }[] = [];
  let headerRows = 0;
  rows.forEach((tr, r) => {
    const row: string[] = [];
    const cells = tr.children.filter(isElement).filter((c) => c.name === 'td' || c.name === 'th');
    if (cells.length > 0 && cells.every((c) => c.name === 'th') && r === headerRows) headerRows++;
    let col = 0;
    const fillPending = () => {
      for (
        let p = pending.find((x) => x.col === col && x.left > 0);
        p;
        p = pending.find((x) => x.col === col && x.left > 0)
      ) {
        row[col] = p.value;
        p.left--;
        col++;
      }
    };
    for (const cell of cells) {
      fillPending();
      const value = text(cell);
      const colspan = Math.max(1, Number(cell.attribs.colspan ?? 1) || 1);
      const rowspan = Math.max(1, Number(cell.attribs.rowspan ?? 1) || 1);
      for (let k = 0; k < colspan; k++) {
        row[col] = value;
        if (rowspan > 1) pending.push({ col, value, left: rowspan - 1 });
        col++;
      }
    }
    fillPending();
    grid.push(row);
  });
  return { grid, headerRows };
}

/**
 * DOCX via mammoth, which maps Word styles to semantic HTML (headings, lists, tables), then a
 * DOM walk into blocks. DOCX has no fixed pages, so locations are block order only.
 * Images are dropped; their alt text is kept when present.
 */
export const parseDocx: DocumentParser = async ({ bytes }) => {
  let html: string;
  try {
    const result = await mammoth.convertToHtml(
      { buffer: Buffer.from(bytes) },
      {
        styleMap: STYLE_MAP,
        convertImage: mammoth.images.imgElement(async () => ({ src: '' })),
      },
    );
    html = result.value;
  } catch {
    throw new ParseError(
      'UNREADABLE',
      'The Word document could not be read. It may be damaged or password-protected.',
    );
  }

  const dom = parseDocument(html);
  const hasTitle = html.includes('class="doc-title"');
  const blocks: Block[] = [];
  const warnings: IngestionWarning[] = [];

  const visit = (nodes: ChildNode[]) => {
    for (const node of nodes) {
      if (!isElement(node)) {
        const loose = text(node);
        if (loose) blocks.push({ kind: 'paragraph', text: loose, loc: {} });
        continue;
      }
      const name = node.name.toLowerCase();
      if (/^h[1-6]$/.test(name)) {
        const value = text(node);
        // With a Title paragraph, Heading N sits one level below it.
        const isTitle = node.attribs.class === 'doc-title';
        const level = isTitle ? 1 : Math.min(6, Number(name[1]) + (hasTitle ? 1 : 0));
        if (value)
          blocks.push({
            kind: 'heading',
            level: level as 1 | 2 | 3 | 4 | 5 | 6,
            text: value,
            loc: {},
          });
      } else if (name === 'p') {
        const alts = DomUtils.getElementsByTagName('img', node, true)
          .map((img) => img.attribs.alt)
          .filter((alt): alt is string => !!alt);
        const value = text(node) || (alts.length ? `[Image: ${alts.join('; ')}]` : '');
        if (value) blocks.push({ kind: 'paragraph', text: value, loc: {} });
      } else if (name === 'ul' || name === 'ol') {
        const items = listItems(node);
        if (items.length) blocks.push({ kind: 'list', ordered: name === 'ol', items, loc: {} });
      } else if (name === 'table') {
        const { grid: raw, headerRows } = tableGrid(node);
        const grid = tidyGrid(raw);
        if (grid.length === 0) continue;
        const split =
          headerRows > 0
            ? { header: grid.slice(0, headerRows), rows: grid.slice(headerRows) }
            : splitHeader(grid);
        blocks.push({ kind: 'table', header: split.header, rows: split.rows, loc: {} });
      } else if (name === 'pre') {
        const value = DomUtils.textContent(node).trim();
        if (value) blocks.push({ kind: 'code', text: value, loc: {} });
      } else {
        visit(node.children);
      }
    }
  };
  visit(dom.children);

  if (blocks.length === 0) throw new ParseError('EMPTY', 'The Word document has no text.');
  const h1 = blocks.find((b) => b.kind === 'heading' && b.level === 1);
  return {
    format: 'docx',
    title: h1 && h1.kind === 'heading' ? h1.text : undefined,
    blocks,
    warnings,
    parser: 'docx@1',
  };
};
