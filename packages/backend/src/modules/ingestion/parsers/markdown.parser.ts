import { Lexer, type Token, type Tokens } from 'marked';
import { normalizeInline, normalizeMultiline } from '../text-normalize.js';
import type { Block, DocumentParser } from '../parsed-document.js';
import { ParseError } from '../parsed-document.js';
import { decodeText } from './text.parser.js';

/** Inline markdown → plain text: emphasis dropped, links keep their text, images their alt. */
function inlineText(tokens: Token[] | undefined, fallback = ''): string {
  if (!tokens) return fallback;
  return tokens
    .map((t) => {
      switch (t.type) {
        case 'text':
          return 'tokens' in t && t.tokens ? inlineText(t.tokens, t.text) : t.text;
        case 'strong':
        case 'em':
        case 'del':
        case 'link':
          return inlineText((t as Tokens.Strong).tokens, (t as Tokens.Strong).text);
        case 'codespan':
          return (t as Tokens.Codespan).text;
        case 'image':
          return (t as Tokens.Image).text;
        case 'br':
          return ' ';
        case 'escape':
          return (t as Tokens.Escape).text;
        case 'html':
          return (t as Tokens.HTML).text.replace(/<[^>]*>/g, '');
        default:
          return 'text' in t && typeof t.text === 'string' ? t.text : '';
      }
    })
    .join('');
}

function listItems(list: Tokens.List, depth = 0): string[] {
  const items: string[] = [];
  for (const item of list.items) {
    const own = item.tokens.filter((t) => t.type !== 'list');
    const text = normalizeInline(
      own
        .map((t) =>
          'tokens' in t && t.tokens ? inlineText(t.tokens) : 'text' in t ? String(t.text) : '',
        )
        .join(' '),
    );
    const marker = item.task ? (item.checked ? '[x] ' : '[ ] ') : '';
    if (text) items.push(`${'  '.repeat(depth)}${marker}${text}`);
    for (const sub of item.tokens) {
      if (sub.type === 'list') items.push(...listItems(sub as Tokens.List, depth + 1));
    }
  }
  return items;
}

/**
 * Markdown via the `marked` lexer (GFM): headings, paragraphs, nested lists (flattened with
 * indentation), GFM tables, fenced code (kept verbatim with its language), blockquotes as
 * paragraphs. Front matter is skipped; raw HTML keeps only its text.
 */
export const parseMarkdown: DocumentParser = async ({ bytes }) => {
  let source = decodeText(bytes).replace(/\r\n?/g, '\n');
  if (!source.trim()) throw new ParseError('EMPTY', 'The file is empty.');

  let lineOffset = 0;
  const frontMatter = /^---\n[\s\S]*?\n---\n/.exec(source);
  if (frontMatter) {
    lineOffset = frontMatter[0].split('\n').length - 1;
    source = source.slice(frontMatter[0].length);
  }

  const tokens = new Lexer({ gfm: true }).lex(source);
  const blocks: Block[] = [];
  let line = 1 + lineOffset;

  const visit = (list: Token[]) => {
    for (const token of list) {
      const loc = { line };
      switch (token.type) {
        case 'heading': {
          const t = token as Tokens.Heading;
          const text = normalizeInline(inlineText(t.tokens, t.text));
          if (text) blocks.push({ kind: 'heading', level: t.depth, text, loc });
          break;
        }
        case 'paragraph': {
          const t = token as Tokens.Paragraph;
          const text = normalizeInline(inlineText(t.tokens, t.text));
          if (text) blocks.push({ kind: 'paragraph', text, loc });
          break;
        }
        case 'list': {
          const items = listItems(token as Tokens.List);
          if (items.length)
            blocks.push({ kind: 'list', ordered: (token as Tokens.List).ordered, items, loc });
          break;
        }
        case 'table': {
          const t = token as Tokens.Table;
          const cell = (c: Tokens.TableCell) => normalizeInline(inlineText(c.tokens, c.text));
          blocks.push({
            kind: 'table',
            header: [t.header.map(cell)],
            rows: t.rows.map((r) => r.map(cell)),
            loc,
          });
          break;
        }
        case 'code': {
          const t = token as Tokens.Code;
          const text = normalizeMultiline(t.text);
          if (text) blocks.push({ kind: 'code', lang: t.lang || undefined, text, loc });
          break;
        }
        case 'blockquote':
          visit((token as Tokens.Blockquote).tokens);
          break;
        case 'html': {
          const text = normalizeInline((token as Tokens.HTML).text.replace(/<[^>]*>/g, ' '));
          if (text) blocks.push({ kind: 'paragraph', text, loc });
          break;
        }
        default:
          break; // space, hr, def
      }
      line += (token.raw.match(/\n/g) ?? []).length;
    }
  };
  visit(tokens);

  const h1 = blocks.find((b) => b.kind === 'heading' && b.level === 1);
  return {
    format: 'md',
    title: h1 && h1.kind === 'heading' ? h1.text : undefined,
    blocks,
    warnings: [],
    parser: 'md@1',
  };
};
