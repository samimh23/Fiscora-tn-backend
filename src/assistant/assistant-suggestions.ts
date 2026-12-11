import type { AnswerLanguage } from './assistant-language';
import { withFrenchSearchHints } from './english-query';
import { detectFinancialQuestion } from './financial-question';
import { isLiveFinancialCandidate } from './live-financial-intent';
import { detectListingQuestion, mayAskPartyTotal } from './party-question';
import { findProductHelp, isProductHelpQuestion } from './product-help';
import { isTeamQuestion } from './team-question';

/*
 * Questions the assistant suggests, built from what the user may already see
 * in the open client file and the firm: a real supplier name, a real invoice
 * number, the late tasks. Each one is checked against the assistant's own
 * routing, so a click always lands on the part that answers it.
 */

export type SuggestionTopic = 'FINANCE' | 'TEAM' | 'DOCUMENTS' | 'HELP';

export interface AssistantSuggestion {
  question: string;
  topic: SuggestionTopic;
}

/** What the user may see; empty values mean "nothing to suggest". */
export interface SuggestionFacts {
  dossierSelected: boolean;
  /** False for a client portal account: firm pages are not theirs. */
  firmMember?: boolean;
  /** Supplier we owe the most on posted invoices. */
  supplierOwed?: string | null;
  /** Customer who owes us the most on posted invoices. */
  customerOwing?: string | null;
  /** A posted invoice worth opening: the most overdue unpaid one, else the latest. */
  invoiceNumber?: string | null;
  /** Latest year with posted entries or finalized statements. */
  statementYear?: number | null;
  /** Supplier of validated purchase invoices, answered exactly from them. */
  documentSupplier?: string | null;
  validatedDocuments?: number;
  validatedInvoices?: number;
  lateTasks?: number;
  openTasks?: number;
  fileTeam?: number;
  timeEntries?: number;
  teamMembers?: number;
}

interface SuggestionText {
  supplierOwed: (name: string) => string;
  customerOwing: (name: string) => string;
  invoice: (number: string) => string;
  statements: (year: number) => string;
  documentSupplier: (name: string) => string;
  documents: string;
  invoiceTotal: string;
  lateTasks: string;
  openTasks: string;
  fileTeam: string;
  time: string;
  team: string;
  upload: string;
  declaration: string;
  tasks: string;
  portalDocuments: string;
  day: string;
}

const FRENCH: SuggestionText = {
  supplierOwed: (name) => `Combien devons-nous à ${name} ?`,
  customerOwing: (name) => `Que nous doit ${name} ?`,
  invoice: (number) => `Détaille la facture ${number}`,
  statements: (year) => `Quel est le résumé financier pour ${year} ?`,
  documentSupplier: (name) => `Combien avons-nous acheté chez ${name} ?`,
  documents: 'Quels documents avons-nous ?',
  invoiceTotal: 'Quel est le total TTC des factures validées ?',
  lateTasks: 'Quelles tâches sont en retard ?',
  openTasks: 'Quelles sont les tâches ouvertes ?',
  fileTeam: 'Qui s’occupe de ce dossier ?',
  time: 'Combien d’heures avons-nous passées sur ce dossier ce mois-ci ?',
  team: 'Qui fait partie de l’équipe du cabinet ?',
  upload: 'Comment déposer une facture et la faire lire par l’IA ?',
  declaration: 'Comment préparer la déclaration mensuelle ?',
  tasks: 'Comment créer et affecter une tâche ?',
  portalDocuments: 'Comment envoyer un document depuis le portail client ?',
  day: 'Comment traiter ma journée dans Fiscora ?',
};

export const SUGGESTION_TEXT: Record<AnswerLanguage, SuggestionText> = {
  fr: FRENCH,
  en: {
    supplierOwed: (name) => `How much do we owe ${name}?`,
    customerOwing: (name) => `How much does ${name} owe us?`,
    invoice: (number) => `Show the details of invoice ${number}`,
    statements: (year) => `What is the financial summary for ${year}?`,
    documentSupplier: (name) => `How much did we spend with ${name}?`,
    documents: 'What documents do we have?',
    invoiceTotal: 'What is the total incl. tax of approved invoices?',
    lateTasks: 'Which tasks are late?',
    openTasks: 'What tasks are open?',
    fileTeam: 'Who works on this file?',
    time: 'How many hours did we spend on this file this month?',
    team: 'Who is on our team?',
    upload: 'How do I upload an invoice and have the AI read it?',
    declaration: 'How do I prepare the monthly tax return?',
    tasks: 'How do I create and assign a task?',
    portalDocuments: 'How do I send a document from the client portal?',
    day: 'How do I work through my day in Fiscora?',
  },
  // Balances, totals and guides are read in French or English only: those
  // stay in French so the answer comes from the right place.
  ar: {
    ...FRENCH,
    documentSupplier: (name) => `كم أنفقنا لدى ${name}؟`,
    documents: 'ما هي الوثائق المتوفرة لدينا؟',
    lateTasks: 'ما هي المهام المتأخرة؟',
    openTasks: 'ما هي المهام المفتوحة؟',
    fileTeam: 'من يعمل على هذا الملف؟',
    time: 'ما هو الوقت المسجل على هذا الملف هذا الشهر؟',
    team: 'من هم أعضاء فريق المكتب؟',
  },
};

/**
 * The part of the assistant that answers a question, in the same order as
 * AssistantService.askContextual: team, live figures, guides, then the
 * client file's documents.
 */
export function suggestionRoute(
  question: string,
  dossierSelected: boolean,
  permissions: ReadonlySet<string>,
): SuggestionTopic | null {
  if (isTeamQuestion(question)) return 'TEAM';
  if (dossierSelected && isLiveFinancialCandidate(question)) return 'FINANCE';
  const guides = findProductHelp(
    withFrenchSearchHints(question),
    undefined,
    permissions,
  );
  if (isProductHelpQuestion(question, guides, { dossierSelected }))
    return 'HELP';
  return dossierSelected ? 'DOCUMENTS' : null;
}

/** A clean name for a button: one line, not too long. */
function chipName(value: string | null | undefined) {
  const name = (value ?? '').replace(/\s+/g, ' ').trim();
  return name && name.length <= 60 && !/[?«»"“”[\]]/.test(name) ? name : null;
}

const MAX_SUGGESTIONS = 10;

export function buildSuggestions(
  facts: SuggestionFacts,
  language: AnswerLanguage,
  permissions: ReadonlySet<string>,
): AssistantSuggestion[] {
  const t = SUGGESTION_TEXT[language];
  const candidates: Array<{
    topic: SuggestionTopic;
    question: string | null;
    // The exact handler behind the question must recognise it.
    handled?: (question: string) => boolean;
  }> = [];
  const add = (
    topic: SuggestionTopic,
    question: string | null,
    handled?: (question: string) => boolean,
  ) => candidates.push({ topic, question, handled });

  const supplierOwed = chipName(facts.supplierOwed);
  const customerOwing = chipName(facts.customerOwing);
  const invoiceNumber = chipName(facts.invoiceNumber);
  const documentSupplier = chipName(facts.documentSupplier);

  add('FINANCE', supplierOwed && t.supplierOwed(supplierOwed));
  add('FINANCE', invoiceNumber && t.invoice(invoiceNumber));
  add('FINANCE', customerOwing && t.customerOwing(customerOwing));
  add(
    'FINANCE',
    facts.statementYear ? t.statements(facts.statementYear) : null,
  );

  add(
    'TEAM',
    facts.lateTasks ? t.lateTasks : facts.openTasks ? t.openTasks : null,
  );
  add('TEAM', facts.fileTeam ? t.fileTeam : null);
  add('TEAM', facts.timeEntries ? t.time : null);
  add('TEAM', (facts.teamMembers ?? 0) > 1 ? t.team : null);

  add(
    'DOCUMENTS',
    documentSupplier && t.documentSupplier(documentSupplier),
    // A list question is answered first: the total must not become one.
    (question) =>
      mayAskPartyTotal(question) && !detectListingQuestion(question),
  );
  add('DOCUMENTS', facts.validatedDocuments ? t.documents : null, (question) =>
    Boolean(detectListingQuestion(question)),
  );
  add(
    'DOCUMENTS',
    facts.validatedInvoices ? t.invoiceTotal : null,
    (question) => Boolean(detectFinancialQuestion(question)),
  );

  // A how-to only when the user may read the guide that answers it.
  const guide = (id: string) => (question: string) =>
    findProductHelp(withFrenchSearchHints(question), undefined, permissions)[0]
      ?.entry.id === id;
  add('HELP', t.upload, guide('document-collection'));
  add('HELP', t.declaration, guide('monthly-declarations'));
  const firm = facts.firmMember !== false;
  add('HELP', firm ? t.tasks : null, guide('tasks'));
  add('HELP', firm ? null : t.portalDocuments, guide('portal-documents'));
  add('HELP', firm ? t.day : null, guide('cabinet-dashboard'));

  const queues: Record<SuggestionTopic, AssistantSuggestion[]> = {
    FINANCE: [],
    TEAM: [],
    DOCUMENTS: [],
    HELP: [],
  };
  const seen = new Set<string>();
  for (const { topic, question, handled } of candidates) {
    if (!question || seen.has(question)) continue;
    if (
      suggestionRoute(question, facts.dossierSelected, permissions) !== topic ||
      (handled && !handled(question))
    )
      continue;
    seen.add(question);
    queues[topic].push({ question, topic });
  }

  // One of each data topic in turn, and a how-to among the first five.
  const data: AssistantSuggestion[] = [];
  const order: SuggestionTopic[] = ['FINANCE', 'TEAM', 'DOCUMENTS'];
  while (order.some((topic) => queues[topic].length)) {
    for (const topic of order) {
      const next = queues[topic].shift();
      if (next) data.push(next);
    }
  }
  return [
    ...data.slice(0, 4),
    ...queues.HELP.slice(0, 1),
    ...data.slice(4),
    ...queues.HELP.slice(1, 2),
  ].slice(0, MAX_SUGGESTIONS);
}
