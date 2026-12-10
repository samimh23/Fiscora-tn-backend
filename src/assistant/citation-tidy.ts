import type { Citation } from './assistant.service';

const TAG = /\[S(\d+)\]/g;

/**
 * An answer that only says the sources hold nothing on the question. Listing
 * those sources as its backing would suggest they support an answer they do
 * not give.
 */
const NOTHING_FOUND = new RegExp(
  [
    String.raw`\b(sources?|documents?|passages?|data)\b[^.\n]{0,40}\b(do(es)?|did) ?n[o'’]t\b[^.\n]{0,25}\b(contain|mention|include|provide|show|say)`,
    String.raw`\bI (could|can|did) ?n[o'’]t find\b`,
    String.raw`\b(sources?|documents?|passages?|données)\b[^.\n]{0,40}\bne (contiennent|contient|mentionnent|mentionne|comportent|fournissent|indiquent|précisent)\b`,
    String.raw`\bje (ne trouve|n.ai trouvé) (pas|aucune?)\b`,
    String.raw`(المصادر|الوثائق|المستندات)[^.\n]{0,40}(لا تحتوي|لا تتضمن|لا تذكر)`,
  ].join('|'),
  'i',
);

const HUMAN_REVIEW =
  /^.*\b(human review|validation humaine|مراجعة بشرية)\b.*$/gim;

export function isNothingFoundAnswer(text: string) {
  const body = text.replace(HUMAN_REVIEW, '').replace(TAG, '').trim();
  const firstSentence = body.split(/(?<=[.!?؟])\s/)[0] ?? '';
  return body.length <= 400 && NOTHING_FOUND.test(firstSentence);
}

function citedOrder(text: string) {
  const order: string[] = [];
  for (const match of text.matchAll(TAG)) {
    const label = `S${match[1]}`;
    if (!order.includes(label)) order.push(label);
  }
  return order;
}

function merge(group: Citation[], label: string): Citation {
  const [first] = group;
  const pages = [
    ...new Set(
      group.flatMap((citation) =>
        citation.pages?.length
          ? citation.pages
          : citation.pageNumber
            ? [citation.pageNumber]
            : [],
      ),
    ),
  ].sort((left, right) => left - right);
  const excerpts = [
    ...new Set(group.map((citation) => citation.excerpt).filter(Boolean)),
  ];
  return {
    ...first,
    label,
    pageNumber: pages.length === 1 ? pages[0] : null,
    ...(first.pages || pages.length ? { pages } : {}),
    ...(excerpts.length
      ? { excerpt: excerpts.join('\n\n').slice(0, 1600) }
      : {}),
  };
}

/**
 * One source per document, numbered in the order the answer first cites it
 * (S1, S2… with no gaps), and the answer's [S#] tags rewritten to match.
 * Sources read but not cited follow the cited ones, unless `citedOnly`.
 * An answer that found nothing cites nothing and lists no source.
 */
export function tidyCitations(
  text: string,
  citations: Citation[],
  options: { citedOnly?: boolean } = {},
): { text: string; citations: Citation[] } {
  const byLabel = new Map(citations.map((item) => [item.label, item]));
  const nothingFound = isNothingFoundAnswer(text);
  const order = nothingFound
    ? []
    : citedOrder(text).filter((label) => byLabel.has(label));

  const groups = new Map<string, Citation[]>();
  const keyOf = (citation: Citation) =>
    `${citation.kind ?? 'DOCUMENT'}:${citation.sourceId}`;
  const add = (citation: Citation) => {
    const key = keyOf(citation);
    groups.set(key, [...(groups.get(key) ?? []), citation]);
  };
  for (const label of order) add(byLabel.get(label)!);
  if (!options.citedOnly) {
    for (const citation of citations)
      if (!order.includes(citation.label)) add(citation);
  }

  const renamed = new Map<string, string>();
  const result: Citation[] = [];
  [...groups.values()].forEach((group, index) => {
    const label = `S${index + 1}`;
    for (const citation of group) renamed.set(citation.label, label);
    result.push(merge(group, label));
  });

  // Each kept tag sits one space after its word; a dropped tag takes its
  // space with it, so no gap is left before the punctuation.
  const tidied = text
    .replace(/[ \t]*\[S(\d+)\]/g, (_, number: string) => {
      const label = nothingFound ? undefined : renamed.get(`S${number}`);
      // A tag pointing at a passage that was never given is dropped too.
      return label ? ` [${label}]` : '';
    })
    // "[S1] [S1]" after merging two passages of one document → "[S1]".
    .replace(/(\[S\d+\])(\s*\1)+/g, '$1')
    .replace(/^ (\[S\d+\])/gm, '$1')
    .replace(/[ \t]+$/gm, '');
  // Nothing found: no source is listed as if it backed the answer.
  return { text: tidied.trim(), citations: nothingFound ? [] : result };
}
