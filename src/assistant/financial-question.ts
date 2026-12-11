import { fromMillimes, toMillimes } from '../common/money';
import type { ApprovedExtractionForIndex } from './accounting-rag';
import { analyzeQuestion } from './query-filters';

/** Purchases and sales are never added together. */
export type FinancialSide = 'PURCHASES' | 'SALES';

export interface FinancialQuestionIntent {
  operation: 'SUM' | 'COUNT';
  field: string | null;
  label: string;
  year: number | null;
  month: number | null;
  /** Only purchases or only sales, when the question names one side. */
  side?: FinancialSide | null;
}

export interface FinancialAggregation {
  answer: string;
  rows: ApprovedExtractionForIndex[];
}

const months: Record<string, number> = {
  janvier: 1,
  fevrier: 2,
  mars: 3,
  avril: 4,
  mai: 5,
  juin: 6,
  juillet: 7,
  aout: 8,
  septembre: 9,
  octobre: 10,
  novembre: 11,
  decembre: 12,
};

const fields: Array<{ field: string; label: string; patterns: RegExp[] }> = [
  {
    field: 'total_incl_tax',
    label: 'total TTC',
    patterns: [/\bttc\b/, /\bincl(uding)?\.? tax/],
  },
  {
    field: 'subtotal_excl_tax',
    label: 'montant HT',
    patterns: [/\bht\b/, /hors taxe/, /\bexcl(uding)?\.? tax/, /before tax/],
  },
  {
    field: 'tax_amount',
    label: 'montant de TVA',
    patterns: [/\btva\b/, /taxe.*valeur/, /\bvat\b/],
  },
  { field: 'fodec_amount', label: 'FODEC', patterns: [/\bfodec\b/] },
  {
    field: 'stamp_tax',
    label: 'timbre fiscal',
    patterns: [/timbre/, /\bstamp\b/],
  },
  {
    field: 'amount_due',
    label: 'montant dû',
    patterns: [/montant.*du/, /reste.*payer/, /\bamount due\b/],
  },
  {
    field: 'total_incl_tax',
    label: 'total TTC',
    patterns: [/total.*factur/, /total.*invoices/],
  },
];

const englishMonths: Record<string, number> = {
  january: 1,
  february: 2,
  march: 3,
  april: 4,
  may: 5,
  june: 6,
  july: 7,
  august: 8,
  september: 9,
  october: 10,
  november: 11,
  december: 12,
};

const ENGLISH_LABELS: Record<string, string> = {
  total_incl_tax: 'total incl. tax',
  subtotal_excl_tax: 'amount excl. tax',
  tax_amount: 'VAT',
  fodec_amount: 'FODEC',
  stamp_tax: 'stamp duty',
  amount_due: 'amount due',
};

function normalize(value: string) {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase('fr');
}

export function detectFinancialQuestion(
  question: string,
): FinancialQuestionIntent | null {
  const normalized = normalize(question);
  const year = Number(normalized.match(/\b(20\d{2})\b/)?.[1] ?? 0) || null;
  const monthEntry = Object.entries(months).find(([name]) =>
    normalized.includes(name),
  );
  const englishMonth = Object.entries(englishMonths).find(([name]) =>
    // "may" is a month only next to a year: "how may I…" is not May.
    new RegExp(name === 'may' ? '\\bmay 20\\d{2}\\b' : `\\b${name}\\b`).test(
      normalized,
    ),
  );
  const month = monthEntry?.[1] ?? englishMonth?.[1] ?? null;
  const category = analyzeQuestion(question).filters.category;
  const side: FinancialSide | null =
    category === 'FACTURES_ACHATS'
      ? 'PURCHASES'
      : category === 'FACTURES_VENTES'
        ? 'SALES'
        : null;
  const count =
    /\b(combien|nombre|how many|number of)\b/.test(normalized) &&
    /factur|piece|document|invoice/.test(normalized);
  if (count) {
    return {
      operation: 'COUNT',
      field: null,
      label: 'nombre de pièces',
      year,
      month,
      side,
    };
  }
  const french = /\b(total|somme|cumul|montant)\b/.test(normalized);
  // In English, "the total of the Nour invoice" is about one document: only
  // totals over several documents or over a period are computed here.
  const english =
    /\b(total|sum|how much)\b/.test(normalized) &&
    (/\b(invoices|documents|all|overall)\b/.test(normalized) ||
      ((year !== null || month !== null || side !== null) &&
        !/\binvoice\b/.test(normalized)));
  if (!french && !english) return null;
  // "Total sales in March" names no amount: it is the invoices' total. "Le
  // montant de la facture d'achat X" is about one document, not a total.
  const sideTotal =
    side !== null &&
    (english || /\b(total|somme|cumul)\b/.test(normalized)) &&
    !/\b(invoice|facture)\b/.test(normalized);
  const match =
    fields.find((candidate) =>
      candidate.patterns.some((pattern) => pattern.test(normalized)),
    ) ?? (sideTotal ? fields[0] : undefined);
  if (!match) return null;
  return {
    operation: 'SUM',
    field: match.field,
    label: match.label,
    year,
    month,
    side,
  };
}

/** The document's category; structured invoices carry their type. */
function sideOf(row: ApprovedExtractionForIndex): FinancialSide | null {
  const type = row.normalized_data.business_invoice_type;
  if (row.category === 'FACTURES_ACHATS' || type === 'ACHAT')
    return 'PURCHASES';
  if (row.category === 'FACTURES_VENTES' || type === 'VENTE') return 'SALES';
  return null;
}

const SIDE_TEXT = {
  PURCHASES: {
    en: 'purchase invoices',
    fr: 'factures d’achat',
    enHeading: 'Purchases',
    frHeading: 'Achats',
  },
  SALES: {
    en: 'sales invoices',
    fr: 'factures de vente',
    enHeading: 'Sales',
    frHeading: 'Ventes',
  },
} as const;

function money(totals: Map<string, bigint>) {
  return [...totals.entries()]
    .map(([code, amount]) => `${fromMillimes(amount)} ${code}`)
    .join(', ');
}

function issuePeriod(data: Record<string, unknown>) {
  const issueDate = typeof data.issue_date === 'string' ? data.issue_date : '';
  const parsed = /^([0-9]{4})-([0-9]{2})/.exec(issueDate);
  return parsed
    ? { year: Number(parsed[1]), month: Number(parsed[2]) }
    : { year: null, month: null };
}

function matchesPeriod(
  row: ApprovedExtractionForIndex,
  intent: FinancialQuestionIntent,
) {
  const issue = issuePeriod(row.normalized_data);
  const year = issue.year ?? row.period_year;
  const month = issue.month ?? row.period_month;
  return (
    (intent.year === null || year === intent.year) &&
    (intent.month === null || month === intent.month)
  );
}

function currency(row: ApprovedExtractionForIndex) {
  const value = row.normalized_data.currency;
  if (typeof value !== 'string' || !value.trim()) return 'TND';
  const code = normalize(value).replace(/[^a-z]/g, '');
  if (['tnd', 'dnt', 'dt', 'dinar', 'dinars'].includes(code)) return 'TND';
  return value.trim().toUpperCase();
}

function signedAmount(row: ApprovedExtractionForIndex, field: string) {
  const value = row.normalized_data[field];
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  try {
    const amount = toMillimes(String(value), field);
    return row.normalized_data.document_type === 'credit_note'
      ? -amount
      : amount;
  } catch {
    return null;
  }
}

function periodLabel(intent: FinancialQuestionIntent, english = false) {
  const names = english ? englishMonths : months;
  const found = Object.entries(names).find(
    ([, value]) => value === intent.month,
  )?.[0];
  const monthName =
    found && english ? found[0].toUpperCase() + found.slice(1) : found;
  const word = english ? 'for' : 'pour';
  if (monthName && intent.year) return ` ${word} ${monthName} ${intent.year}`;
  if (intent.year) return ` ${word} ${intent.year}`;
  if (monthName) return ` ${word} ${monthName}`;
  return '';
}

export function aggregateFinancialQuestion(
  rows: ApprovedExtractionForIndex[],
  intent: FinancialQuestionIntent,
  language: 'fr' | 'en' | 'ar' = 'fr',
): FinancialAggregation | null {
  const english = language === 'en';
  const side = intent.side ?? null;
  const matching = rows.filter((row) => {
    const type = row.normalized_data.document_type;
    return (
      matchesPeriod(row, intent) &&
      (!side || sideOf(row) === side) &&
      (type === 'invoice' || type === 'credit_note' || type === undefined)
    );
  });
  const period = periodLabel(intent, english);
  if (intent.operation === 'COUNT') {
    if (!matching.length) return null;
    return {
      answer: english
        ? `The number of ${side ? SIDE_TEXT[side].en : 'documents'}${period} is ${matching.length}.`
        : side
          ? `Le nombre de ${SIDE_TEXT[side].fr}${period} est de ${matching.length}.`
          : `Le ${intent.label}${period} est de ${matching.length}.`,
      rows: matching,
    };
  }

  // Purchases and sales are summed apart: VAT paid and VAT collected, or what
  // was bought and what was sold, never make one meaningful total.
  const groups = new Map<
    FinancialSide | 'OTHER',
    { totals: Map<string, bigint>; count: number; creditNotes: boolean }
  >();
  const used: ApprovedExtractionForIndex[] = [];
  for (const row of matching) {
    const amount = signedAmount(row, intent.field!);
    if (amount === null) continue;
    const key = sideOf(row) ?? 'OTHER';
    const group = groups.get(key) ?? {
      totals: new Map<string, bigint>(),
      count: 0,
      creditNotes: false,
    };
    const code = currency(row);
    group.totals.set(code, (group.totals.get(code) ?? 0n) + amount);
    group.count += 1;
    if (row.normalized_data.document_type === 'credit_note')
      group.creditNotes = true;
    groups.set(key, group);
    used.push(row);
  }
  if (!used.length) return null;
  const label = english
    ? (ENGLISH_LABELS[intent.field!] ?? intent.label)
    : intent.label;
  if (groups.size === 1) {
    const [[key, group]] = [...groups.entries()];
    const named = key === 'OTHER' ? null : SIDE_TEXT[key];
    return {
      answer: english
        ? `The ${label}${named ? ` of ${named.en}` : ''}${period} is ${money(group.totals)}${group.creditNotes ? ' (credit notes deducted)' : ''}, calculated exactly from ${used.length} validated document(s).`
        : `Le ${label}${named ? ` des ${named.fr}` : ''}${period} est de ${money(group.totals)}${group.creditNotes ? ' (avoirs déduits)' : ''}, calculé exactement à partir de ${used.length} pièce(s) validée(s).`,
      rows: used,
    };
  }
  const lines = (['PURCHASES', 'SALES', 'OTHER'] as const)
    .filter((key) => groups.has(key))
    .map((key) => {
      const group = groups.get(key)!;
      const heading =
        key === 'OTHER'
          ? english
            ? 'Other documents'
            : 'Autres pièces'
          : SIDE_TEXT[key][english ? 'enHeading' : 'frHeading'];
      const detail = english
        ? `${group.count} document(s)${group.creditNotes ? ', credit notes deducted' : ''}`
        : `${group.count} pièce(s)${group.creditNotes ? ', avoirs déduits' : ''}`;
      return `- ${heading}${english ? ':' : ' :'} ${money(group.totals)} (${detail})`;
    });
  return {
    answer: english
      ? `The ${label}${period}, calculated exactly from ${used.length} validated document(s):\n${lines.join('\n')}`
      : `Le ${label}${period}, calculé exactement à partir de ${used.length} pièce(s) validée(s) :\n${lines.join('\n')}`,
    rows: used,
  };
}
