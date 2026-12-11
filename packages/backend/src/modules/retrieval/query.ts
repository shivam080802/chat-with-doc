/**
 * Query analysis, done once per question and shared by every stage: the normalised text for
 * embedding and caching, content terms for keyword matching and coverage, and "exact" tokens
 * (numbers, codes, quoted phrases) that must match verbatim to count.
 */

const STOPWORDS = new Set(
  `a about above after again against all am an and any are as at be because been before being below between both but by can could did do does doing down during each few for from further had has have having he her here hers herself him himself his how i if in into is it its itself just me more most my myself no nor not now of off on once only or other our ours ourselves out over own same she should so some such than that the their theirs them themselves then there these they this those through to too under until up very was we were what when where which while who whom why will with would you your yours yourself yourselves tell show give list find explain describe document documents please according`.split(
    ' ',
  ),
);

export interface AnalyzedQuery {
  /** NFKC, collapsed whitespace: the text that is embedded and keyword-searched. */
  text: string;
  /** Lower-case content words (stopwords removed), stemmed lightly, unique. */
  terms: string[];
  /** Tokens that must match verbatim: numbers, codes like "W-9" or "Q3", quoted phrases. */
  exact: string[];
}

/** Light suffix stripping so "rates" matches "rate" and "invoicing" matches "invoice". */
export function stem(word: string): string {
  if (word.length <= 4) return word;
  return word.replace(/(?:ies)$/, 'y').replace(/(?:ing|ed|es|s|ly)$/, '');
}

/** Lower-case words of a text (letters, digits, inner dots/hyphens kept: "4.2", "w-9"). */
export function words(text: string): string[] {
  return text.toLowerCase().match(/[\p{L}\p{N}]+(?:[.\-/][\p{L}\p{N}]+)*/gu) ?? [];
}

export function analyzeQuery(raw: string): AnalyzedQuery {
  const text = raw.normalize('NFKC').replace(/\s+/g, ' ').trim();
  const phrases = [...text.matchAll(/"([^"]{2,100})"/g)].map((m) => m[1]!.toLowerCase().trim());
  const tokens = words(text);
  const terms = [...new Set(tokens.filter((w) => !STOPWORDS.has(w) && w.length > 1).map(stem))];
  // Numbers and mixed letter/digit codes are matched exactly ("2025", "4.2", "q3", "w-9").
  const codes = tokens.filter((w) => /\d/.test(w));
  return { text, terms, exact: [...new Set([...phrases, ...codes])] };
}
