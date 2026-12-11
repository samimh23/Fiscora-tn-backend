import { evaluateRagCase } from './rag-evaluation';
import {
  evaluateRouting,
  formatRoutingSummary,
  keywordRoute,
  type RoutingCase,
} from './routing-evaluation';

const everything = new Set([
  'users.view',
  'tasks.view',
  'documents.view',
  'declarations.view',
]);

describe('routing evaluation', () => {
  it('scores each question against every route it accepts', () => {
    const cases: RoutingCase[] = [
      { id: 'a', category: 'team', question: 'q1', expected: 'TEAM' },
      {
        id: 'b',
        category: 'team',
        question: 'q2',
        expected: ['DOCUMENT_SEARCH', 'LIVE_FINANCE'],
      },
      { id: 'c', category: 'guide', question: 'q3', expected: 'GUIDE' },
    ];
    const summary = evaluateRouting(cases, (testCase) =>
      testCase.id === 'c' ? 'DOCUMENT_SEARCH' : 'LIVE_FINANCE',
    );
    expect(summary).toMatchObject({
      total: 3,
      passed: 1,
      accuracy: 0.333,
      byCategory: {
        team: { total: 2, passed: 1 },
        guide: { total: 1, passed: 0 },
      },
    });
    expect(summary.misses.map((miss) => miss.id)).toEqual(['a', 'c']);
    expect(formatRoutingSummary(summary)).toContain(
      'a: "q1" went to LIVE_FINANCE, expected TEAM [Gemini may send it back]',
    );
  });

  it('follows the order of the API without a file open', () => {
    const context = {
      dossierSelected: false,
      permissions: everything,
      documents: [],
    };
    expect(keywordRoute({ question: 'Which tasks are late?' }, context)).toBe(
      'TEAM',
    );
    expect(
      keywordRoute({ question: 'How do I upload an invoice?' }, context),
    ).toBe('GUIDE');
    // Client portal accounts never read the firm's team.
    expect(
      keywordRoute(
        { question: 'Which tasks are late?' },
        { ...context, clientPortal: true },
      ),
    ).not.toBe('TEAM');
    // Without a file, owed amounts have nothing to read.
    expect(
      keywordRoute(
        { question: 'How much do we owe Garage Hamdi Auto?' },
        context,
      ),
    ).toBe('NO_ANSWER');
  });

  it('accepts any of several answer scopes', () => {
    const testCase = {
      id: 'x',
      question: 'q',
      expectedScope: ['DOCUMENT', 'LIVE_FINANCIAL'],
    };
    const answer = (scope: string) => ({ answer: 'ok', citations: [], scope });
    expect(evaluateRagCase(testCase, answer('LIVE_FINANCIAL')).passed).toBe(
      true,
    );
    expect(evaluateRagCase(testCase, answer('PRODUCT_HELP')).failures).toEqual([
      'Wrong answer scope: PRODUCT_HELP',
    ]);
  });
});
