import { PermissionNames } from '../database/permissions';
import {
  buildSuggestions,
  SUGGESTION_TEXT,
  suggestionRoute,
  type SuggestionFacts,
} from './assistant-suggestions';
import type { AnswerLanguage } from './assistant-language';
import { detectFinancialQuestion } from './financial-question';
import { detectListingQuestion, mayAskPartyTotal } from './party-question';

const everything = new Set<string>(Object.values(PermissionNames));
const languages: AnswerLanguage[] = ['fr', 'en', 'ar'];

const full: SuggestionFacts = {
  dossierSelected: true,
  supplierOwed: 'MYTEK',
  customerOwing: 'Hôtel Dar Yasmine',
  invoiceNumber: 'FV-2026-013',
  statementYear: 2025,
  documentSupplier: 'Tunisianet',
  validatedDocuments: 12,
  validatedInvoices: 8,
  lateTasks: 2,
  openTasks: 5,
  fileTeam: 2,
  timeEntries: 4,
  teamMembers: 3,
};

describe('suggested questions', () => {
  describe.each(languages)('in %s', (language) => {
    const t = SUGGESTION_TEXT[language];
    const route = (question: string, dossier = true) =>
      suggestionRoute(question, dossier, everything);

    it('sends live figures to the live records', () => {
      for (const question of [
        t.supplierOwed('MYTEK'),
        t.customerOwing('Hôtel Dar Yasmine'),
        t.invoice('FV-2026-013'),
        t.statements(2025),
      ])
        expect([question, route(question)]).toEqual([question, 'FINANCE']);
    });

    it('sends team questions to the team records, with or without a file', () => {
      for (const question of [
        t.lateTasks,
        t.openTasks,
        t.fileTeam,
        t.time,
        t.team,
      ]) {
        expect([question, route(question)]).toEqual([question, 'TEAM']);
        expect([question, route(question, false)]).toEqual([question, 'TEAM']);
      }
    });

    it('answers document questions exactly from the validated documents', () => {
      const supplier = t.documentSupplier('Tunisianet');
      expect(route(supplier)).toBe('DOCUMENTS');
      expect(mayAskPartyTotal(supplier)).toBe(true);
      expect(detectListingQuestion(supplier)).toBeNull();
      expect(route(t.documents)).toBe('DOCUMENTS');
      expect(detectListingQuestion(t.documents)?.kind).toBe('DOCUMENTS');
      expect(route(t.invoiceTotal)).toBe('DOCUMENTS');
      expect(detectListingQuestion(t.invoiceTotal)).toBeNull();
      expect(mayAskPartyTotal(t.invoiceTotal)).toBe(false);
      expect(detectFinancialQuestion(t.invoiceTotal)).not.toBeNull();
    });

    it('sends how-to questions to the guides', () => {
      for (const question of [
        t.upload,
        t.declaration,
        t.tasks,
        t.portalDocuments,
        t.day,
      ]) {
        expect([question, route(question)]).toEqual([question, 'HELP']);
        expect([question, route(question, false)]).toEqual([question, 'HELP']);
      }
    });

    it('keeps every suggestion when everything is visible', () => {
      const result = buildSuggestions(full, language, everything);
      expect(result).toHaveLength(10);
      expect(result.slice(0, 5).map((item) => item.topic)).toEqual([
        'FINANCE',
        'TEAM',
        'DOCUMENTS',
        'FINANCE',
        'HELP',
      ]);
    });
  });

  it('builds the questions from the file’s own names and numbers', () => {
    const questions = buildSuggestions(full, 'en', everything).map(
      (item) => item.question,
    );
    expect(questions.slice(0, 5)).toEqual([
      'How much do we owe MYTEK?',
      'Which tasks are late?',
      'How much did we spend with Tunisianet?',
      'Show the details of invoice FV-2026-013',
      'How do I upload an invoice and have the AI read it?',
    ]);
  });

  it('suggests only team questions and guides without a client file', () => {
    const result = buildSuggestions(
      { dossierSelected: false, lateTasks: 0, openTasks: 3, teamMembers: 4 },
      'fr',
      everything,
    );
    expect(result).toEqual([
      { question: 'Quelles sont les tâches ouvertes ?', topic: 'TEAM' },
      { question: 'Qui fait partie de l’équipe du cabinet ?', topic: 'TEAM' },
      {
        question: 'Comment déposer une facture et la faire lire par l’IA ?',
        topic: 'HELP',
      },
      {
        question: 'Comment préparer la déclaration mensuelle ?',
        topic: 'HELP',
      },
    ]);
  });

  it('suggests nothing the user cannot see', () => {
    const result = buildSuggestions(
      { dossierSelected: true },
      'en',
      everything,
    );
    expect(result.map((item) => item.topic)).toEqual(['HELP', 'HELP']);
  });

  it('drops a name that would send the question elsewhere or look broken', () => {
    const result = buildSuggestions(
      {
        dossierSelected: true,
        // "staff" reads as a team question, not a supplier balance.
        supplierOwed: 'STAFF PLUS',
        customerOwing: 'Client "VIP" ?',
        invoiceNumber: 'X'.repeat(80),
      },
      'en',
      everything,
    );
    expect(result.map((item) => item.question)).toEqual([
      'How do I upload an invoice and have the AI read it?',
      'How do I prepare the monthly tax return?',
    ]);
  });

  it('offers only how-to questions whose guide the user may read', () => {
    const portal = new Set(['client_portal.view', 'documents.view']);
    const client = { dossierSelected: true, firmMember: false };
    expect(
      buildSuggestions(client, 'fr', portal).map((item) => item.question),
    ).toEqual([
      'Comment déposer une facture et la faire lire par l’IA ?',
      'Comment envoyer un document depuis le portail client ?',
    ]);
    // In English the firm's document guide answers it first: left out.
    expect(
      buildSuggestions(client, 'en', portal).map((item) => item.question),
    ).toEqual(['How do I upload an invoice and have the AI read it?']);
    expect(
      buildSuggestions({ dossierSelected: false }, 'fr', new Set()).map(
        (item) => item.question,
      ),
    ).toEqual(['Comment traiter ma journée dans Fiscora ?']);
  });

  it('keeps balances in French for Arabic and asks the rest in Arabic', () => {
    const questions = buildSuggestions(full, 'ar', everything).map(
      (item) => item.question,
    );
    expect(questions).toContain('Combien devons-nous à MYTEK ?');
    expect(questions).toContain('ما هي المهام المتأخرة؟');
    expect(questions).toContain('كم أنفقنا لدى Tunisianet؟');
  });
});
