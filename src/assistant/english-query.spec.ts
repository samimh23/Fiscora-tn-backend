import { frenchSearchHints, withFrenchSearchHints } from './english-query';
import {
  aggregateFinancialQuestion,
  detectFinancialQuestion,
} from './financial-question';
import { isLiveFinancialCandidate } from './live-financial-intent';
import {
  findProductHelp,
  isProductHelpQuestion,
  productHelpEntries,
} from './product-help';
import type { ApprovedExtractionForIndex } from './accounting-rag';

describe('English questions over French documents', () => {
  it('adds the French words an English document question stands for', () => {
    const hints = frenchSearchHints(
      'What items are on the Nour Bureautique invoice, with their unit prices?',
    );
    expect(hints).toContain('facture');
    expect(hints).toContain('prix unitaire');
    expect(hints).toContain('désignation');
  });

  it('finds the bank statement and the transfer words', () => {
    const hints = frenchSearchHints(
      'What does the November bank statement say about the transfer from Hôtel Dar Yasmine?',
    );
    expect(hints).toContain('relevé bancaire');
    expect(hints).toContain('virement');
  });

  it('leaves French questions unchanged', () => {
    const question =
      'Quels articles figurent sur la facture Nour Bureautique ?';
    expect(frenchSearchHints(question)).toBe('');
    expect(withFrenchSearchHints(question)).toBe(question);
  });

  it('keeps the English question and appends the hints', () => {
    const text = withFrenchSearchHints('When is the invoice due?');
    expect(text.startsWith('When is the invoice due?\n')).toBe(true);
    expect(text).toContain('échéance');
  });
});

describe('English questions about the app', () => {
  const allPermissions = new Set(
    productHelpEntries.flatMap((entry) =>
      entry.permission ? [entry.permission] : [],
    ),
  );

  it.each([
    [
      'How do I upload an invoice and have the AI read it?',
      'document-collection',
    ],
    ['How do I invite a team member?', 'team-access'],
    ['How do I reconcile a bank statement?', 'banking'],
    ['How do I lock the month?', 'period-closing'],
    ['How do I sign a TEIF invoice for El Fatoora?', 'teif-signature'],
    ['How do I assign a task to my worker?', 'tasks'],
    ['Where can I see the profitability of a client file?', 'profitability'],
    ['How do I prepare the monthly VAT return?', 'monthly-declarations'],
    ['How do I start the timer and submit my time?', 'time-tracking'],
    ['How do I approve my worker time?', 'time-tracking'],
    ['How do I set the hourly cost of a team member?', 'profitability'],
    ['How do I send a message to my accountant?', 'portal-messages'],
    ['How do I check the data read by the AI?', 'document-review'],
    ['How do I create a new client file?', 'dossiers-list'],
    [
      'How do I request a missing document from a client?',
      'document-request-public-link',
    ],
  ])('answers "%s" with the %s guide', (question, guide) => {
    const matches = findProductHelp(
      withFrenchSearchHints(question),
      undefined,
      allPermissions,
    );
    expect(matches[0]?.entry.id).toBe(guide);
    expect(
      isProductHelpQuestion(question, matches, { dossierSelected: true }),
    ).toBe(true);
  });

  it('ranks the guide asked about above the generic client file guide', () => {
    const matches = findProductHelp(
      'Où voir la rentabilité d’un dossier client ?',
      undefined,
      allPermissions,
    );
    expect(matches[0].entry.id).toBe('profitability');
  });

  it('treats English how-to payment questions as help, not live data', () => {
    expect(
      isLiveFinancialCandidate('How can I record a supplier payment?'),
    ).toBe(false);
    expect(
      isLiveFinancialCandidate('Where do I see the customer payments?'),
    ).toBe(false);
    expect(
      isLiveFinancialCandidate('How much do we owe Nour Bureautique?'),
    ).toBe(true);
  });

  it('recognises English wording that asks how a screen works', () => {
    const matches = findProductHelp(
      withFrenchSearchHints('What is the closing tab for?'),
      undefined,
      allPermissions,
    );
    expect(
      isProductHelpQuestion('What is the closing tab for?', matches, {
        dossierSelected: true,
      }),
    ).toBe(true);
  });
});

describe('English totals', () => {
  const row = (
    id: string,
    month: number,
    data: Record<string, unknown>,
  ): ApprovedExtractionForIndex => ({
    document_id: id,
    original_name: `${id}.png`,
    category: 'FACTURES_ACHATS',
    period_year: 2026,
    period_month: month,
    normalized_data: { document_type: 'invoice', currency: 'TND', ...data },
  });
  const rows = [
    row('nour', 11, { tax_amount: '390.640', issue_date: '2026-11-04' }),
    row('tunnet', 11, { tax_amount: '35.910', issue_date: '2026-11-01' }),
    row('october', 10, { tax_amount: '19.000', issue_date: '2026-10-20' }),
  ];

  it('sums the VAT of one month and answers in English', () => {
    const intent = detectFinancialQuestion(
      'How much VAT did we pay in November 2026?',
    );
    expect(intent).toMatchObject({
      operation: 'SUM',
      field: 'tax_amount',
      year: 2026,
      month: 11,
    });
    const result = aggregateFinancialQuestion(rows, intent!, 'en');
    expect(result?.answer).toBe(
      'The VAT of purchase invoices for November 2026 is 426.550 TND, calculated exactly from 2 validated document(s).',
    );
  });

  it('counts the invoices of a month in English', () => {
    const intent = detectFinancialQuestion(
      'How many invoices do we have for November?',
    );
    expect(intent).toMatchObject({ operation: 'COUNT', month: 11 });
    expect(aggregateFinancialQuestion(rows, intent!, 'en')?.answer).toBe(
      'The number of documents for November is 2.',
    );
  });

  it('leaves the total of one named invoice to the documents', () => {
    expect(
      detectFinancialQuestion(
        'What is the total of the Nour Bureautique invoice?',
      ),
    ).toBeNull();
  });

  it('does not read "may" or "marchandises" as a month', () => {
    expect(
      detectFinancialQuestion('How may I get the total VAT of all invoices?')
        ?.month,
    ).toBeNull();
    expect(
      detectFinancialQuestion('Quel est le total TTC des marchandises ?')
        ?.month,
    ).toBeNull();
  });
});
