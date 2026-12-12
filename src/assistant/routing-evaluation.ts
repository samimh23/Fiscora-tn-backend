import type { ApprovedExtractionForIndex } from './accounting-rag';
import { isEntityFollowUp, resolveFollowUp } from './conversation-follow-up';
import {
  findNamedDocuments,
  mayNameADocument,
} from './document-name-reference';
import { withFrenchSearchHints } from './english-query';
import {
  aggregateFinancialQuestion,
  detectFinancialQuestion,
} from './financial-question';
import {
  isLiveFinancialCandidate,
  isLiveFinancialFollowUp,
} from './live-financial-intent';
import {
  answerListing,
  answerPartyTotal,
  detectListingQuestion,
  mayAskPartyTotal,
} from './party-question';
import { findProductHelp, isProductHelpQuestion } from './product-help';
import { namesDocumentReference } from './query-filters';
import { isTeamFollowUpCandidate, isTeamQuestion } from './team-question';
import type { RagEvaluationCase } from './rag-evaluation';

/*
 * Which part of the assistant answers a question. The routing set measures
 * how often a question reaches the right one, so a new router can be
 * compared with today's keyword rules on the same questions.
 */

export type AssistantRoute =
  /** The firm's team, tasks and logged time. */
  | 'TEAM'
  /** Current balances, invoice and payment details, yearly statements. */
  | 'LIVE_FINANCE'
  /** How to use Fiscora, and general accounting or tax knowledge. */
  | 'GUIDE'
  /** Exact lists, counts and totals over every validated document. */
  | 'EXACT'
  /** What one or a few validated documents say. */
  | 'DOCUMENT_SEARCH'
  /** The assistant asks which document or invoice is meant. */
  | 'CLARIFICATION'
  /** Nothing answers it. */
  | 'NO_ANSWER';

/** The `scope` the API returns with an answer from each route. */
export const ROUTE_SCOPES: Record<AssistantRoute, string | null> = {
  TEAM: 'TEAM_TASKS',
  LIVE_FINANCE: 'LIVE_FINANCIAL',
  GUIDE: 'PRODUCT_HELP',
  EXACT: 'ACCOUNTING_CALCULATION',
  DOCUMENT_SEARCH: 'DOCUMENT',
  CLARIFICATION: 'CLARIFICATION',
  NO_ANSWER: null,
};

export interface RoutingCase {
  id: string;
  question: string;
  /** Where it should be answered; several when each would be right. */
  expected: AssistantRoute | AssistantRoute[];
  category: string;
  /** Asked just before, in the same conversation. */
  previous?: { question: string; route: AssistantRoute };
  /** What makes the question hard. */
  note?: string;
}

export interface RoutingContext {
  dossierSelected: boolean;
  permissions: ReadonlySet<string>;
  /** Validated documents of the open file, for the exact answers. */
  documents: ApprovedExtractionForIndex[];
  clientPortal?: boolean;
}

const TEAM_PERMISSIONS = [
  'users.view',
  'tasks.view',
  'dossiers.assign',
  'time_tracking.view',
  'profitability.view',
];

const PAYMENT_WORDS =
  /\b(remaining|outstanding|unpaid|paid|payments?|settle|solde|impay|reglements?|paiements?|reste)\b/i;

/**
 * Today's keyword routing, step by step in the order of
 * AssistantService.askContextual and then ask(). Exact answers run on the
 * given documents. When the live-figures gate opens, Gemini then picks the
 * operation: that case counts as LIVE_FINANCE here; the API run settles it.
 */
export function keywordRoute(
  testCase: Pick<RoutingCase, 'question' | 'previous'>,
  context: RoutingContext,
): AssistantRoute {
  const { question, previous } = testCase;
  const { dossierSelected, permissions } = context;
  const teamAllowed =
    !context.clientPortal &&
    TEAM_PERMISSIONS.some((permission) => permissions.has(permission));
  if (
    teamAllowed &&
    (isTeamQuestion(question) ||
      (dossierSelected &&
        previous?.route === 'TEAM' &&
        isTeamFollowUpCandidate(question)))
  )
    return 'TEAM';
  if (
    dossierSelected &&
    (isLiveFinancialCandidate(question) || isLiveFinancialFollowUp(question))
  )
    return documentRoute(question, previous, context);
  // The API runner sends no page, like most questions typed in the chat.
  const guides = findProductHelp(
    withFrenchSearchHints(question),
    undefined,
    permissions,
  );
  if (isProductHelpQuestion(question, guides, { dossierSelected }))
    return 'GUIDE';
  if (dossierSelected) return documentRoute(question, previous, context);
  return guides.length ? 'GUIDE' : 'NO_ANSWER';
}

/** AssistantService.ask(): follow-ups, named files, exact answers, live figures, search. */
function documentRoute(
  asked: string,
  previous: RoutingCase['previous'],
  context: RoutingContext,
): AssistantRoute {
  let question = asked;
  if (isEntityFollowUp(question) && previous) {
    const followUp = resolveFollowUp(question, {
      question: previous.question,
      citations: [],
    });
    if (followUp.clarification) return 'CLARIFICATION';
    question = followUp.question;
  }
  const { documents } = context;
  let namedFile = false;
  if (mayNameADocument(asked)) {
    const reference = findNamedDocuments(
      asked,
      documents.map((row) => ({
        id: row.document_id,
        original_name: row.original_name,
      })),
    );
    if (reference.matches.length === 1) namedFile = true;
    else if (!reference.matches.length && reference.missing)
      return 'CLARIFICATION';
  }
  if (namedFile)
    return PAYMENT_WORDS.test(question) ? 'LIVE_FINANCE' : 'DOCUMENT_SEARCH';
  const listing = detectListingQuestion(question);
  if (listing && answerListing(documents, listing, 'en')) return 'EXACT';
  if (
    !listing &&
    mayAskPartyTotal(question) &&
    answerPartyTotal(documents, question, 'en')
  )
    return 'EXACT';
  if (
    isLiveFinancialCandidate(question) ||
    (previous && isLiveFinancialFollowUp(question))
  )
    return 'LIVE_FINANCE';
  const intent = detectFinancialQuestion(question);
  if (
    intent &&
    !namesDocumentReference(question) &&
    aggregateFinancialQuestion(documents, intent, 'en')
  )
    return 'EXACT';
  return 'DOCUMENT_SEARCH';
}

export interface RoutingResult {
  id: string;
  category: string;
  question: string;
  expected: AssistantRoute[];
  actual: AssistantRoute;
  passed: boolean;
  note?: string;
}

export interface RoutingSummary {
  total: number;
  passed: number;
  accuracy: number;
  byCategory: Record<string, { total: number; passed: number }>;
  misses: RoutingResult[];
}

export function evaluateRouting(
  cases: RoutingCase[],
  route: (testCase: RoutingCase) => AssistantRoute,
): RoutingSummary {
  const results = cases.map((testCase): RoutingResult => {
    const expected = [testCase.expected].flat();
    const actual = route(testCase);
    return {
      id: testCase.id,
      category: testCase.category,
      question: testCase.question,
      expected,
      actual,
      passed: expected.includes(actual),
      note: testCase.note,
    };
  });
  const byCategory: RoutingSummary['byCategory'] = {};
  for (const result of results) {
    const entry = (byCategory[result.category] ??= { total: 0, passed: 0 });
    entry.total += 1;
    if (result.passed) entry.passed += 1;
  }
  const passed = results.filter((result) => result.passed).length;
  return {
    total: results.length,
    passed,
    accuracy: results.length
      ? Math.round((passed / results.length) * 1000) / 1000
      : 0,
    byCategory,
    misses: results.filter((result) => !result.passed),
  };
}

/** A readable report: the score, then every miss. */
export function formatRoutingSummary(summary: RoutingSummary) {
  const lines = [
    `Routing: ${summary.passed}/${summary.total} (${Math.round(summary.accuracy * 100)}%)`,
    ...Object.entries(summary.byCategory).map(
      ([category, entry]) => `  ${category}: ${entry.passed}/${entry.total}`,
    ),
  ];
  if (summary.misses.length) lines.push('Misses:');
  for (const miss of summary.misses) {
    // Past the live-figures gate, Gemini may still hand it to the documents.
    const modelDecides =
      miss.actual === 'LIVE_FINANCE' ? ' [Gemini may send it back]' : '';
    lines.push(
      `  ${miss.id}: "${miss.question}" went to ${miss.actual}, expected ${miss.expected.join(' or ')}${miss.note ? ` (${miss.note})` : ''}${modelDecides}`,
    );
  }
  return lines.join('\n');
}

/** The same questions for the API runner, scored on the answer's scope. */
export function routingApiCases(cases: RoutingCase[]): RagEvaluationCase[] {
  return cases.map((testCase) => ({
    id: `routing-${testCase.id}`,
    question: testCase.question,
    category: `routing_${testCase.category}`,
    expectedScope: [testCase.expected]
      .flat()
      .map((route) => ROUTE_SCOPES[route])
      .filter((scope): scope is string => Boolean(scope)),
    ...(testCase.previous
      ? { setupQuestions: [testCase.previous.question] }
      : {}),
  }));
}
