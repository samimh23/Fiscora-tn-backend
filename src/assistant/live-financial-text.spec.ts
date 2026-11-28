import { LIVE_FINANCIAL_TEXT } from './live-financial-text';

describe('LIVE_FINANCIAL_TEXT.invoiceHeadline', () => {
  it('describes a posted sales invoice in the language of the question', () => {
    expect(
      LIVE_FINANCIAL_TEXT.en.invoiceHeadline(
        'VENTE',
        'FACTURE',
        'COMPTABILISEE',
      ),
    ).toBe('Sales invoice — posted');
    expect(
      LIVE_FINANCIAL_TEXT.fr.invoiceHeadline(
        'VENTE',
        'FACTURE',
        'COMPTABILISEE',
      ),
    ).toBe('Facture de vente — comptabilisée');
  });

  it('describes a purchase credit note and keeps an unknown status code', () => {
    expect(
      LIVE_FINANCIAL_TEXT.en.invoiceHeadline('ACHAT', 'AVOIR', 'VALIDEE'),
    ).toBe('Purchase credit note — validated');
    expect(
      LIVE_FINANCIAL_TEXT.en.invoiceHeadline('ACHAT', 'FACTURE', 'INCONNU'),
    ).toBe('Purchase invoice — INCONNU');
  });

  it('never prints the raw type and kind codes in English', () => {
    const text = LIVE_FINANCIAL_TEXT.en.invoiceHeadline(
      'VENTE',
      'FACTURE',
      'ANNULEE',
    );
    expect(text).not.toMatch(/VENTE|FACTURE|ANNULEE/);
  });
});

describe('LIVE_FINANCIAL_TEXT.paymentLabels', () => {
  it('translates payment codes and keeps unknown methods as entered', () => {
    expect(
      LIVE_FINANCIAL_TEXT.en.paymentLabels(
        'ENCAISSEMENT',
        'Virement',
        'COMPTABILISE',
      ),
    ).toEqual({
      direction: 'receipt',
      method: 'bank transfer',
      status: 'posted',
    });
    expect(
      LIVE_FINANCIAL_TEXT.en.paymentLabels(
        'DECAISSEMENT',
        'Mobile wallet',
        'ANNULE',
      ),
    ).toEqual({
      direction: 'disbursement',
      method: 'Mobile wallet',
      status: 'cancelled',
    });
  });
});
