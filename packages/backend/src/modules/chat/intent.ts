/**
 * Cheap, deterministic checks on the wording of a question. No model call: they run on
 * every question and a miss only means the normal search path answers.
 *
 * They route a question to one of two context strategies (see docs/architecture.md, "Question
 * routing"): a lookup gets the few most relevant passages; a whole-document request
 * ("summarize this document", "analyze the report") gets the document in reading order.
 */

const DOC =
  '(?:document|doc|file|pdf|report|paper|contract|agreement|policy|handbook|manual|spreadsheet|workbook|sheet)';

/** A follow-on word that narrows the request to a topic ("…the report on cloud costs"). */
const NARROWED = String.raw`(?!\s+(?:on|about|regarding|for|of)\b)`;

const WHOLE_DOCUMENT = new RegExp(
  [
    String.raw`\bsummar(?:y|ies|ise|ize|ised|ized|ising|izing)\b`,
    String.raw`\b(?:overview|outline|gist|tl;?dr|synopsis|recap)\b`,
    String.raw`\b(?:key|main) (?:points|takeaways|ideas|topics|findings|highlights)\b`,
    String.raw`\bwhat(?:'s| is| are)? (?:this|that|the|these) ${DOC}s? (?:\w+ )?about\b`,
    String.raw`\bwhat (?:does|do) (?:this|that|the|these) ${DOC}s? (?:say|cover|contain)\b${NARROWED}`,
    String.raw`\b(?:analy[sz]e|analysis of|review|assess|evaluate|critique|explain|break down|go through|walk me through) (?:this|that|the|these|my|our)? ?(?:\w+ )?${DOC}s?\b${NARROWED}`,
  ].join('|'),
  'i',
);

const THIS_DOCUMENT = new RegExp(
  String.raw`\b(?:this|that|the attached|the uploaded|the same|the above) ${DOC}\b`,
  'i',
);

/**
 * The question is about a document as a whole: "summarize this document", "key points",
 * "what is this file about", "analyze the report", "review this contract".
 */
export function isWholeDocumentRequest(question: string): boolean {
  return WHOLE_DOCUMENT.test(question);
}

/** The question points at one document without naming it ("this document", "that file"). */
export function refersToOneDocument(question: string): boolean {
  return THIS_DOCUMENT.test(question);
}
