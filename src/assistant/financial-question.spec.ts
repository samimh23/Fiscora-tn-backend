import type { ApprovedExtractionForIndex } from './accounting-rag';
import {
  aggregateFinancialQuestion,
  detectFinancialQuestion,
} from './financial-question';

const rows: ApprovedExtractionForIndex[] = [
  {
    document_id: 'invoice',
    original_name: 'facture.pdf',
    category: 'Factures achats',
    period_year: 2026,
    period_month: 9,
    normalized_data: {
      document_type: 'invoice',
      issue_date: '2026-09-10',
      currency: 'TND',
      total_incl_tax: 120,
      tax_amount: 19,
    },
  },
  {
    document_id: 'credit',
    original_name: 'avoir.pdf',
    category: 'Factures achats',
    period_year: 2026,
    period_month: 9,
    normalized_data: {
      document_type: 'credit_note',
      issue_date: '2026-09-12',
      currency: 'TND',
      total_incl_tax: 20,
      tax_amount: 3,
    },
  },
];

describe('financial question routing', () => {
  it.each([
    ['FODEC', 'fodec_amount'],
    ['TVA', 'tax_amount'],
    ['HT', 'subtotal_excl_tax'],
  ])(
    'does not replace explicit %s with the generic invoice total',
    (label, field) => {
      expect(
        detectFinancialQuestion(`Quel est le total ${label} des factures ?`)
          ?.field,
      ).toBe(field);
    },
  );
  it('detects a period-specific TTC aggregation', () => {
    expect(
      detectFinancialQuestion('Quel est le total TTC de septembre 2026 ?'),
    ).toMatchObject({
      operation: 'SUM',
      field: 'total_incl_tax',
      year: 2026,
      month: 9,
    });
  });

  it('calculates in millimes and subtracts credit notes', () => {
    const intent = detectFinancialQuestion(
      'Quel est le total TTC de septembre 2026 ?',
    )!;
    const result = aggregateFinancialQuestion(rows, intent);
    expect(result?.answer).toContain('100.000 TND');
    expect(result?.rows).toHaveLength(2);
  });

  it('does not route descriptive questions to deterministic totals', () => {
    expect(
      detectFinancialQuestion('Quels fournisseurs apparaissent ?'),
    ).toBeNull();
  });

  it('combines Tunisian dinar aliases from documents and structured invoices', () => {
    const intent = detectFinancialQuestion('Quel est le total TTC ?')!;
    const result = aggregateFinancialQuestion(
      [
        rows[0],
        {
          document_id: 'business-invoice',
          original_name: 'Facture A-001',
          category: 'Facture métier',
          period_year: 2026,
          period_month: 9,
          source_kind: 'BUSINESS_INVOICE',
          source_path: '/factures?dossierId=dossier',
          normalized_data: {
            document_type: 'invoice',
            issue_date: '2026-09-15',
            currency: 'Dinar',
            total_incl_tax: 30,
          },
        },
      ],
      intent,
    );

    expect(result?.answer).toContain('150.000 TND');
    expect(result?.rows).toHaveLength(2);
  });
});

describe('purchases and sales', () => {
  const row = (
    id: string,
    category: string,
    data: Record<string, unknown>,
  ): ApprovedExtractionForIndex => ({
    document_id: id,
    original_name: `${id}.pdf`,
    category,
    period_year: 2026,
    period_month: 3,
    normalized_data: {
      document_type: 'invoice',
      issue_date: '2026-03-10',
      currency: 'TND',
      ...data,
    },
  });
  const rows = [
    row('purchase', 'FACTURES_ACHATS', { total_incl_tax: 119, tax_amount: 19 }),
    row('sale', 'FACTURES_VENTES', { total_incl_tax: 238, tax_amount: 38 }),
    row('credit', 'FACTURES_VENTES', {
      document_type: 'credit_note',
      total_incl_tax: '23.800',
      tax_amount: '3.800',
    }),
    // An invoice entered in Fiscora carries its type instead of a category.
    row('entered', 'Facture métier', {
      business_invoice_type: 'ACHAT',
      total_incl_tax: '6.100',
      tax_amount: 1,
    }),
  ];
  const answer = (question: string, language: 'fr' | 'en') =>
    aggregateFinancialQuestion(
      rows,
      detectFinancialQuestion(question)!,
      language,
    )?.answer;

  it('reads the side the question names', () => {
    expect(
      detectFinancialQuestion('How much VAT did we pay on purchases in March?'),
    ).toMatchObject({ field: 'tax_amount', side: 'PURCHASES', month: 3 });
    expect(
      detectFinancialQuestion(
        'Quel est le montant de TVA des ventes de mars ?',
      ),
    ).toMatchObject({ field: 'tax_amount', side: 'SALES', month: 3 });
    expect(
      detectFinancialQuestion(
        'What is the total incl. tax of approved invoices?',
      )?.side,
    ).toBeNull();
    expect(detectFinancialQuestion('total sales in march')).toMatchObject({
      operation: 'SUM',
      field: 'total_incl_tax',
      side: 'SALES',
    });
    // One invoice is read from its document, never totalled.
    expect(
      detectFinancialQuestion(
        'Quel est le montant de la facture d’achat de Garage Hamdi ?',
      ),
    ).toBeNull();
  });

  it('sums only the side asked', () => {
    expect(
      answer('How much VAT did we pay on purchases in March 2026?', 'en'),
    ).toBe(
      'The VAT of purchase invoices for March 2026 is 20.000 TND, calculated exactly from 2 validated document(s).',
    );
    expect(
      answer('Quel est le montant de TVA des ventes de mars ?', 'fr'),
    ).toBe(
      'Le montant de TVA des factures de vente pour mars est de 34.200 TND (avoirs déduits), calculé exactement à partir de 2 pièce(s) validée(s).',
    );
    expect(
      answer('How many purchase invoices do we have in March 2026?', 'en'),
    ).toBe('The number of purchase invoices for March 2026 is 2.');
  });

  it('never adds purchases and sales together', () => {
    expect(
      answer(
        'What is the total incl. tax of all invoices for March 2026?',
        'en',
      ),
    ).toBe(
      'The total incl. tax for March 2026, calculated exactly from 4 validated document(s):\n- Purchases: 125.100 TND (2 document(s))\n- Sales: 214.200 TND (2 document(s), credit notes deducted)',
    );
    expect(answer('Quel est le total TTC de mars 2026 ?', 'fr')).toBe(
      'Le total TTC pour mars 2026, calculé exactement à partir de 4 pièce(s) validée(s) :\n- Achats : 125.100 TND (2 pièce(s))\n- Ventes : 214.200 TND (2 pièce(s), avoirs déduits)',
    );
  });
});
