import {
  evaluateRouting,
  formatRoutingSummary,
  keywordRoute,
} from '../assistant/routing-evaluation';
import { evalExtractionRows } from './rag-eval/fixture';
import { buildRoutingCases } from './rag-eval/routing-cases';
import { PermissionNames } from '../database/permissions';

/**
 * Scores today's keyword routing on the English routing questions, offline:
 *
 *   npm run assistant:eval:routing
 *
 * Questions that reach the live-figures gate count as live figures here; run
 * `npm run assistant:eval -- --routing` against the API for Gemini's choice.
 */
const documents = evalExtractionRows();
const summary = evaluateRouting(buildRoutingCases(), (testCase) =>
  keywordRoute(testCase, {
    dossierSelected: true,
    // An owner: every guide and every answer is allowed.
    permissions: new Set<string>(Object.values(PermissionNames)),
    documents,
  }),
);
console.log(formatRoutingSummary(summary));
