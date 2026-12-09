import { createHash } from 'node:crypto';
import {
  buildAccountingChunks,
  outdatedIndexedDocuments,
  type ApprovedExtractionForIndex,
} from './accounting-rag';
import { withFrenchSearchHints } from './english-query';
import {
  buildProductHelpContext,
  findProductHelp,
  isProductHelpQuestion,
  permittedProductHelp,
  productHelpEntries,
} from './product-help';

const allPermissions = new Set(
  productHelpEntries.flatMap((entry) =>
    entry.permission ? [entry.permission] : [],
  ),
);
const open = { dossierSelected: true };
const route = (question: string) =>
  isProductHelpQuestion(
    question,
    findProductHelp(
      withFrenchSearchHints(question),
      '/assistant',
      allPermissions,
    ),
    open,
  );

describe('app questions reach the guides whatever the wording', () => {
  it.each([
    'how to file for taxes',
    'How do I file my taxes?',
    'How can I pay the VAT for November?',
    'How do I declare the monthly VAT?',
    'How do I upload an invoice?',
    'How can we add a new client?',
    'How do I invite my accountant colleague?',
    'How to export the balance sheet?',
    'How do I record a supplier payment?',
    'How should I reconcile the bank?',
    'How do I see the audit log?',
    'How do I change the language?',
    'How do I switch to Arabic?',
    'How can I generate the financial statements?',
    'How do I ask the client for a missing document?',
    'How to create a credit note?',
    'How do I record a fixed asset?',
    'How do I run payroll?',
    'How do I set up two-factor authentication?',
    'How can I pay my Fiscora subscription?',
    'Where can I find the tax calendar?',
    'Where do I see my notifications?',
    'how to lock november',
    'how to sign the electronic invoice',
    'Comment déposer la déclaration de TVA ?',
    'Comment faire un rapprochement bancaire ?',
    'Comment puis-je inviter un collaborateur ?',
    'Où trouver la rentabilité des dossiers ?',
    'Comment peut-on clôturer le mois ?',
  ])('"%s" goes to the guides', (question) => {
    expect(route(question)).toBe(true);
  });

  it.each([
    'What items are on the Nour Bureautique invoice, with their unit prices?',
    'Which invoice shows 2 381,000 DT?',
    'What consulting work did we bill to Hôtel Dar Yasmine?',
    'When is the Hôtel Dar Yasmine invoice due?',
    'Which RIB does Nour Bureautique print on its invoice?',
    'What internet plan does TunNet Telecom provide, and at what speed?',
    'What does the November bank statement say about the transfer from Hôtel Dar Yasmine?',
    "What was the manager's salary in 2024?",
    'Quelle est la date d’émission du document TTEL-2026-01-1920 ?',
  ])('"%s" stays a question on the documents', (question) => {
    expect(route(question)).toBe(false);
  });

  it.each([
    ['how to file for taxes', 'monthly-declarations'],
    ['How do I file my taxes?', 'monthly-declarations'],
    ['How do I pay the taxes for November?', 'monthly-declarations'],
  ])('ranks "%s" under %s even on the assistant page', (question, guide) => {
    const matches = findProductHelp(
      withFrenchSearchHints(question),
      '/assistant',
      allPermissions,
    );
    expect(matches[0]?.entry.id).toBe(guide);
  });

  it('still explains the assistant when asked about it on its page', () => {
    const matches = findProductHelp(
      withFrenchSearchHints('How do I use the assistant?'),
      '/assistant',
      allPermissions,
    );
    expect(matches[0]?.entry.id).toBe('assistant');
  });
});

describe('the whole guide catalog reaches the model', () => {
  it('puts the likely guides first, then every other guide the user may read', () => {
    const catalog = permittedProductHelp(allPermissions);
    const matches = findProductHelp(
      withFrenchSearchHints('how to file for taxes'),
      '/assistant',
      allPermissions,
    );
    const context = buildProductHelpContext(matches, catalog);
    expect(context.match(/GUIDE_FISCORA/g)).toHaveLength(catalog.length);
    expect(context.indexOf('Préparer une déclaration mensuelle')).toBeLessThan(
      context.indexOf('Utiliser l’Assistant Fiscora'),
    );
  });

  it('never shows a guide the user may not open', () => {
    const catalog = permittedProductHelp(new Set());
    expect(catalog.every((entry) => !entry.permission)).toBe(true);
  });
});

describe('outdated index detection', () => {
  const row: ApprovedExtractionForIndex = {
    document_id: 'doc-03',
    original_name: '03-facture-vente-dar-yasmine.png',
    category: 'FACTURES_VENTES',
    period_year: 2026,
    period_month: 11,
    normalized_data: {
      document_type: 'invoice',
      document_number: 'SC-2026-041',
      issue_date: '2026-11-10',
      due_date: '2026-11-25',
      supplier: { name: 'SAFRAN CONSEIL SARL' },
      customer: { name: 'HÔTEL DAR YASMINE SA' },
      total_incl_tax: 2381,
    },
  };
  const storedFor = (contents: string[]) =>
    contents.map((content, index) => ({
      source_id: 'doc-03',
      chunk_index: index,
      content_hash: createHash('sha256').update(content).digest('hex'),
    }));
  const current = buildAccountingChunks(row).map((chunk) => chunk.content);

  it('leaves an up-to-date document alone', () => {
    expect(outdatedIndexedDocuments([row], storedFor(current))).toEqual([]);
  });

  it('flags a document indexed with older text', () => {
    const older = current.map((content) =>
      content.replace(/\nDate d’échéance: .*$/m, ''),
    );
    expect(outdatedIndexedDocuments([row], storedFor(older))).toEqual([
      'doc-03',
    ]);
  });

  it('flags a confirmed document that was never indexed', () => {
    expect(outdatedIndexedDocuments([row], [])).toEqual(['doc-03']);
  });
});
