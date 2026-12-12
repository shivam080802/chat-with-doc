/**
 * Cheap, deterministic checks on the wording of a question. No model call: they run on
 * every question and a miss only means the normal search path answers.
 */

const DOC =
  '(?:document|doc|file|pdf|report|paper|contract|agreement|policy|handbook|manual|spreadsheet|workbook|sheet)';

const SUMMARY = new RegExp(
  [
    String.raw`\bsummar(?:y|ies|ise|ize|ised|ized|ising|izing)\b`,
    String.raw`\b(?:overview|outline|gist|tl;?dr|synopsis|recap)\b`,
    String.raw`\b(?:key|main) (?:points|takeaways|ideas|topics|findings|highlights)\b`,
    String.raw`\bwhat(?:'s| is| are)? (?:this|that|the|these) ${DOC}s? (?:\w+ )?about\b`,
    String.raw`\bwhat (?:does|do) (?:this|that|the|these) ${DOC}s? (?:say|cover|contain)\b`,
  ].join('|'),
  'i',
);

const THIS_DOCUMENT = new RegExp(
  String.raw`\b(?:this|that|the attached|the uploaded|the same|the above) ${DOC}\b`,
  'i',
);

/** "Summarize this document", "key points", "what is this file about"… */
export function isSummaryRequest(question: string): boolean {
  return SUMMARY.test(question);
}

/** The question points at one document without naming it ("this document", "that file"). */
export function refersToOneDocument(question: string): boolean {
  return THIS_DOCUMENT.test(question);
}
