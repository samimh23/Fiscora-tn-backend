import type { Citation } from './assistant.service';
import { isNothingFoundAnswer, tidyCitations } from './citation-tidy';

const passage = (
  label: string,
  sourceId: string,
  page: number | null,
  excerpt = `${sourceId} ${label}`,
): Citation => ({
  label,
  chunkId: `chunk-${label}`,
  sourceId,
  sourceName: `${sourceId}.png`,
  pageNumber: page,
  pages: page ? [page] : [],
  kind: 'DOCUMENT',
  excerpt,
});

const guide = (label: string, id: string): Citation => ({
  label,
  chunkId: `product-help:${id}`,
  sourceId: id,
  sourceName: id,
  pageNumber: null,
  kind: 'PRODUCT_HELP',
});

describe('one source per document, numbered in citation order', () => {
  const passages = [
    passage('S1', 'releve', 1),
    passage('S2', 'releve', 1),
    passage('S3', 'releve', 1),
    passage('S4', 'facture', 2),
  ];

  it('merges the passages of one document under one number', () => {
    const result = tidyCitations(
      'Virement reçu [S2]. Facture payée [S4] [S3].',
      passages,
    );
    expect(result.text).toBe('Virement reçu [S1]. Facture payée [S2] [S1].');
    expect(result.citations.map((item) => [item.label, item.sourceId])).toEqual(
      [
        ['S1', 'releve'],
        ['S2', 'facture'],
      ],
    );
    expect(result.citations[0].pages).toEqual([1]);
    expect(result.citations[0].excerpt).toContain('releve S2');
    expect(result.citations[0].excerpt).toContain('releve S3');
  });

  it('writes one tag where merged passages were cited side by side', () => {
    expect(tidyCitations('Solde 14 707,450 DT [S1] [S2].', passages).text).toBe(
      'Solde 14 707,450 DT [S1].',
    );
  });

  it('keeps the sources read but not cited after the cited ones', () => {
    const result = tidyCitations('Facture payée [S4].', passages);
    expect(result.citations.map((item) => item.sourceId)).toEqual([
      'facture',
      'releve',
    ]);
    expect(result.text).toBe('Facture payée [S1].');
  });

  it('drops a tag that points at no passage', () => {
    expect(tidyCitations('Montant 120 DT [S9].', passages).text).toBe(
      'Montant 120 DT.',
    );
  });

  it('numbers cited guides without gaps and drops the others', () => {
    const guides = ['a', 'b', 'c', 'd'].map((id, index) =>
      guide(`S${index + 1}`, id),
    );
    const result = tidyCitations(
      '1. Ouvrez la page [S1].\n2. Suivez le calendrier [S3].',
      guides,
      { citedOnly: true },
    );
    expect(result.text).toBe(
      '1. Ouvrez la page [S1].\n2. Suivez le calendrier [S2].',
    );
    expect(result.citations.map((item) => [item.label, item.sourceId])).toEqual(
      [
        ['S1', 'a'],
        ['S2', 'c'],
      ],
    );
  });

  it('keeps an answer with no citation free of sources when only cited ones count', () => {
    expect(
      tidyCitations('Information générale : …', [guide('S1', 'a')], {
        citedOnly: true,
      }).citations,
    ).toEqual([]);
  });
});

describe('answers that found nothing', () => {
  const passages = [
    passage('S1', 'releve', null),
    passage('S2', 'releve', 1),
    passage('S3', 'releve', 1),
  ];

  it.each([
    'The provided sources do not contain any information about a worker [S1] [S2] [S3].\n\nA human review is still required for any accounting or tax decision.',
    'The documents don’t mention any employee [S1].',
    'I could not find a payslip in these documents [S2].',
    'Les sources fournies ne contiennent aucune information sur un salarié [S1] [S2].',
    'Je ne trouve pas de bulletin de paie dans les documents [S3].',
    'المصادر المقدمة لا تحتوي على أي معلومات عن موظف [S1].',
  ])('lists no source as the backing of "%s"', (text) => {
    expect(isNothingFoundAnswer(text)).toBe(true);
    const result = tidyCitations(text, passages);
    expect(result.text).not.toMatch(/\[S\d+\]/);
    expect(result.text).not.toMatch(/\s[.،]/);
    expect(result.citations).toEqual([]);
  });

  it.each([
    'The invoice does not mention a PO number [S1].',
    'The November statement shows a transfer of 2 381,000 DT from Hôtel Dar Yasmine [S2].',
    'Date d’échéance : 2026-11-25 [S1].',
  ])('keeps the citations of "%s"', (text) => {
    expect(isNothingFoundAnswer(text)).toBe(false);
    expect(tidyCitations(text, passages).text).toMatch(/\[S1\]/);
  });
});
