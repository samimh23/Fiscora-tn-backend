import {
  type AssistantRoute,
  evaluateRouting,
  keywordRoute,
  routingApiCases,
} from '../../assistant/routing-evaluation';
import { PermissionNames } from '../../database/permissions';
import { evalExtractionRows } from './fixture';
import { buildRoutingCases } from './routing-cases';

const ROUTES: AssistantRoute[] = [
  'TEAM',
  'LIVE_FINANCE',
  'GUIDE',
  'EXACT',
  'DOCUMENT_SEARCH',
  'CLARIFICATION',
  'NO_ANSWER',
];

/**
 * Questions today's keyword routing sends to the wrong place. A fix removes
 * its id from this list; a question that breaks is a new miss and fails.
 */
const KNOWN_MISSES = [
  'team-who-file',
  'team-logged-time',
  'team-overloaded',
  'team-finished',
  'team-behind',
  'finance-owe-typo',
  'finance-why-open',
  'finance-pnl',
  'finance-name-clash',
  'finance-receivables',
  'guide-sign',
  'guide-vat-rate',
  'guide-vat-deadline',
  'guide-credit-note',
  'exact-top-supplier',
  'exact-bank-statements',
  'exact-sales-march',
  'doc-closing-balance',
  'follow-finance',
  'follow-period',
];

describe('English routing questions', () => {
  const cases = buildRoutingCases();

  it('are unique, in English and labelled with known routes', () => {
    expect(cases.length).toBeGreaterThanOrEqual(50);
    expect(new Set(cases.map((item) => item.id)).size).toBe(cases.length);
    for (const item of cases) {
      expect(item.question).not.toMatch(/[؀-ۿ]/);
      for (const route of [item.expected].flat()) {
        expect(ROUTES).toContain(route);
      }
    }
    expect(new Set(cases.map((item) => item.category))).toEqual(
      new Set(['team', 'finance', 'guide', 'exact', 'document', 'follow_up']),
    );
  });

  it('has no new miss in today’s keyword routing', () => {
    const documents = evalExtractionRows();
    const permissions = new Set<string>(Object.values(PermissionNames));
    const summary = evaluateRouting(cases, (testCase) =>
      keywordRoute(testCase, { dossierSelected: true, permissions, documents }),
    );
    const newMisses = summary.misses
      .filter((miss) => !KNOWN_MISSES.includes(miss.id))
      .map((miss) => `${miss.id} went to ${miss.actual}`);
    expect(newMisses).toEqual([]);
    expect(
      KNOWN_MISSES.every((id) => cases.some((item) => item.id === id)),
    ).toBe(true);
  });

  it('runs against the API with the answer scopes of each route', () => {
    const apiCases = routingApiCases(cases);
    expect(apiCases).toHaveLength(cases.length);
    expect(
      apiCases.find((item) => item.id === 'routing-doc-on-invoice'),
    ).toEqual({
      id: 'routing-doc-on-invoice',
      question: cases.find((item) => item.id === 'doc-on-invoice')?.question,
      category: 'routing_document',
      expectedScope: ['DOCUMENT', 'LIVE_FINANCIAL'],
    });
    expect(
      apiCases.find((item) => item.id === 'routing-follow-team'),
    ).toMatchObject({
      setupQuestions: ['Which tasks are late?'],
      expectedScope: ['TEAM_TASKS'],
    });
  });
});
