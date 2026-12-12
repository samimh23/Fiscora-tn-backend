/**
 * English questions and the part of the assistant that should answer each
 * one. They name the synthetic dossier's real parties and invoices (see
 * `fixture.ts`), so the same set runs offline on today's keyword routing and
 * against the API on the seeded dossier. Wording is what people really type:
 * lower case, contractions, typos, missing question marks, follow-ups.
 */
import type { RoutingCase } from '../../assistant/routing-evaluation';
import { EVAL_INVOICES, EVAL_YEAR } from './fixture';

function purchaseNumber(code: string, month: number) {
  const prefix = `${code}-${EVAL_YEAR}-${String(month).padStart(2, '0')}-`;
  const invoice = EVAL_INVOICES.find(
    (item) => item.kind === 'purchase' && item.number.startsWith(prefix),
  );
  if (!invoice) throw new Error(`No purchase invoice ${prefix}`);
  return invoice.number;
}

function firstSaleNumber() {
  const invoice = EVAL_INVOICES.find((item) => item.kind === 'sale');
  if (!invoice) throw new Error('No sale invoice');
  return invoice.number;
}

export function buildRoutingCases(): RoutingCase[] {
  const sale = firstSaleNumber();
  const garageApril = purchaseNumber('GHA', 4);
  return [
    // The firm's team, tasks and logged time.
    {
      id: 'team-worker',
      category: 'team',
      question: 'do i have a worker?',
      expected: 'TEAM',
    },
    {
      id: 'team-late',
      category: 'team',
      question: 'Which tasks are late?',
      expected: 'TEAM',
    },
    {
      id: 'team-who-file',
      category: 'team',
      question: "who's working on this file",
      expected: 'TEAM',
      note: 'contraction, no question mark',
    },
    {
      id: 'team-today',
      category: 'team',
      question: 'What should I work on today?',
      expected: 'TEAM',
    },
    {
      id: 'team-hours',
      category: 'team',
      question: 'How many hours did we log on this client this month?',
      expected: 'TEAM',
    },
    {
      id: 'team-profitable',
      category: 'team',
      question: 'Is this file profitable?',
      expected: 'TEAM',
    },
    {
      id: 'team-cost-justified',
      category: 'team',
      question: "Is Worker1's time worth the fee?",
      expected: 'TEAM',
    },
    {
      id: 'team-logged-time',
      category: 'team',
      question: 'Has anyone logged time on this file this week?',
      expected: 'TEAM',
      note: '"logged time" instead of "time logged"',
    },
    {
      id: 'team-overloaded',
      category: 'team',
      question: 'Is Ahmed overloaded right now?',
      expected: 'TEAM',
      note: 'no task or team word',
    },
    {
      id: 'team-members',
      category: 'team',
      question: 'who is on our team',
      expected: 'TEAM',
    },
    {
      id: 'team-finished',
      category: 'team',
      question: 'What did Ahmed finish this month?',
      expected: 'TEAM',
      note: 'no task word',
    },
    {
      id: 'team-behind',
      category: 'team',
      question: 'Is anyone behind schedule?',
      expected: 'TEAM',
      note: 'no task word',
    },

    // Live figures: balances, invoices and payments, yearly statements.
    {
      id: 'finance-partial',
      category: 'finance',
      question: 'do we have partial payments ?',
      expected: 'LIVE_FINANCE',
    },
    {
      id: 'finance-owe',
      category: 'finance',
      question: 'How much do we owe Garage Hamdi Auto?',
      expected: 'LIVE_FINANCE',
    },
    {
      id: 'finance-owe-typo',
      category: 'finance',
      question: 'how much do we ow garage hamdi',
      expected: 'LIVE_FINANCE',
      note: 'typo in "owe"',
    },
    {
      id: 'finance-customer-owes',
      category: 'finance',
      question: 'What does Clinique Les Oliviers still owe us?',
      expected: 'LIVE_FINANCE',
    },
    {
      id: 'finance-unpaid-customers',
      category: 'finance',
      question: "Which customers haven't paid yet?",
      expected: 'LIVE_FINANCE',
    },
    {
      id: 'finance-show-invoice',
      category: 'finance',
      question: `Show invoice ${sale}`,
      expected: 'LIVE_FINANCE',
    },
    {
      id: 'finance-invoice-paid',
      category: 'finance',
      question: `Has ${sale} been paid?`,
      expected: 'LIVE_FINANCE',
    },
    {
      id: 'finance-why-open',
      category: 'finance',
      question: `Why is ${garageApril} still open?`,
      expected: 'LIVE_FINANCE',
      note: 'invoice number without the word invoice',
    },
    {
      id: 'finance-profit',
      category: 'finance',
      question: `What was our profit in ${EVAL_YEAR}?`,
      expected: 'LIVE_FINANCE',
    },
    {
      id: 'finance-pnl',
      category: 'finance',
      question: `Give me the P&L for ${EVAL_YEAR}`,
      expected: 'LIVE_FINANCE',
      note: 'abbreviation',
    },
    {
      id: 'finance-cash',
      category: 'finance',
      question: "What's our cash position?",
      expected: 'LIVE_FINANCE',
    },
    {
      id: 'finance-hotel',
      category: 'finance',
      question: 'How much does Hôtel Bel Azur owe us?',
      expected: 'LIVE_FINANCE',
    },
    {
      id: 'finance-name-clash',
      category: 'finance',
      question: 'How much do we owe Staff Plus?',
      expected: 'LIVE_FINANCE',
      note: 'supplier name contains a team word',
    },
    {
      id: 'finance-receivables',
      category: 'finance',
      question: 'show me receivables',
      expected: 'LIVE_FINANCE',
      note: 'plural accounting word',
    },

    // How to use Fiscora, and general accounting or tax knowledge.
    {
      id: 'guide-upload',
      category: 'guide',
      question: 'How do I upload an invoice?',
      expected: 'GUIDE',
    },
    {
      id: 'guide-taxes',
      category: 'guide',
      question: 'how to file my taxes',
      expected: 'GUIDE',
    },
    {
      id: 'guide-bank',
      category: 'guide',
      question: 'Where can I find the bank reconciliation?',
      expected: 'GUIDE',
    },
    {
      id: 'guide-invite',
      category: 'guide',
      question: 'How can I invite a colleague?',
      expected: 'GUIDE',
      note: 'team word inside a how-to',
    },
    {
      id: 'guide-assign',
      category: 'guide',
      question: 'How do I assign a task to Ahmed?',
      expected: 'GUIDE',
      note: 'task word inside a how-to',
    },
    {
      id: 'guide-button',
      category: 'guide',
      question: 'What does the Validate button do?',
      expected: 'GUIDE',
    },
    {
      id: 'guide-sign',
      category: 'guide',
      question: 'Can I sign invoices with El Fatoora?',
      expected: 'GUIDE',
      note: 'yes/no wording instead of "how"',
    },
    {
      id: 'guide-vat-rate',
      category: 'guide',
      question: "What's the standard VAT rate in Tunisia?",
      expected: 'GUIDE',
      note: 'general tax knowledge',
    },
    {
      id: 'guide-vat-deadline',
      category: 'guide',
      question: 'When is the monthly VAT return due?',
      expected: 'GUIDE',
      note: 'general tax knowledge',
    },
    {
      id: 'guide-close',
      category: 'guide',
      question: 'how do i close the month',
      expected: 'GUIDE',
    },
    {
      id: 'guide-credit-note',
      category: 'guide',
      question: 'What is a credit note?',
      expected: 'GUIDE',
      note: 'general accounting knowledge',
    },

    // Exact lists, counts and totals over every validated document.
    {
      id: 'exact-documents',
      category: 'exact',
      question: 'What documents do we have?',
      expected: 'EXACT',
    },
    {
      id: 'exact-march',
      category: 'exact',
      question: 'List the invoices from March',
      expected: 'EXACT',
    },
    {
      id: 'exact-count',
      category: 'exact',
      question: 'How many invoices do we have?',
      expected: 'EXACT',
    },
    {
      id: 'exact-suppliers',
      category: 'exact',
      question: 'Who are our suppliers?',
      expected: 'EXACT',
    },
    {
      id: 'exact-supplier-count',
      category: 'exact',
      question: 'how many suppliers do we have',
      expected: 'EXACT',
    },
    {
      id: 'exact-top-supplier',
      category: 'exact',
      question: 'Which supplier do we spend the most with?',
      expected: 'EXACT',
      note: 'ranking without "biggest" or "top"',
    },
    {
      id: 'exact-bank-statements',
      category: 'exact',
      question: 'show me all the bank statements',
      expected: 'EXACT',
    },
    {
      id: 'exact-total-ttc',
      category: 'exact',
      question: 'What is the total incl. tax of approved invoices?',
      expected: 'EXACT',
    },
    {
      id: 'exact-vat-march',
      category: 'exact',
      question: 'How much VAT did we pay on purchases in March?',
      expected: 'EXACT',
    },
    {
      id: 'exact-party-total',
      category: 'exact',
      question: 'How much did we spend with Garage Hamdi Auto?',
      expected: 'EXACT',
    },
    {
      id: 'exact-sales-march',
      category: 'exact',
      question: 'total sales in march',
      expected: 'EXACT',
    },
    {
      id: 'exact-invoiced-customer',
      category: 'exact',
      question: 'How much have we invoiced Clinique Les Oliviers?',
      expected: 'EXACT',
    },
    {
      id: 'exact-vat-year',
      category: 'exact',
      question: `What's the total VAT for ${EVAL_YEAR}?`,
      expected: 'EXACT',
    },

    // What one or a few validated documents say.
    {
      id: 'doc-due',
      category: 'document',
      question: 'When is the Télécom Horizon Tunisie invoice from March due?',
      expected: 'DOCUMENT_SEARCH',
    },
    {
      id: 'doc-tax-id',
      category: 'document',
      question: "What's the tax ID of Imprimerie El Amal?",
      expected: 'DOCUMENT_SEARCH',
    },
    {
      id: 'doc-bought',
      category: 'document',
      question: 'What did we buy from Bureau Équipement Sfax?',
      expected: 'DOCUMENT_SEARCH',
    },
    {
      id: 'doc-closing-balance',
      category: 'document',
      question: "What's the closing balance on the BIAT statement for March?",
      expected: 'DOCUMENT_SEARCH',
      note: '"balance" is also a live-figures word',
    },
    {
      id: 'doc-on-invoice',
      category: 'document',
      question: `What's on invoice ${sale}?`,
      expected: ['DOCUMENT_SEARCH', 'LIVE_FINANCE'],
    },
    {
      id: 'doc-phone-bill',
      category: 'document',
      question: 'summarize the March phone bill',
      expected: 'DOCUMENT_SEARCH',
    },
    {
      id: 'doc-stamp',
      category: 'document',
      question:
        'Is there a stamp duty on the April Imprimerie El Amal invoice?',
      expected: 'DOCUMENT_SEARCH',
    },
    {
      id: 'doc-iban',
      category: 'document',
      question: "What's the IBAN on our bank statement?",
      expected: 'DOCUMENT_SEARCH',
    },
    {
      id: 'doc-hotel-payment',
      category: 'document',
      question: "When did Hôtel Bel Azur's payment reach the bank?",
      expected: ['DOCUMENT_SEARCH', 'LIVE_FINANCE'],
      note: 'the payment shows on the bank statement',
    },

    // Short follow-ups that only make sense after the previous question.
    {
      id: 'follow-team',
      category: 'follow_up',
      question: 'and Ahmed?',
      previous: { question: 'Which tasks are late?', route: 'TEAM' },
      expected: 'TEAM',
    },
    {
      id: 'follow-finance',
      category: 'follow_up',
      question: 'and Garage Hamdi Auto?',
      previous: {
        question: 'How much do we owe Transports Ben Salah?',
        route: 'LIVE_FINANCE',
      },
      expected: 'LIVE_FINANCE',
    },
    {
      id: 'follow-period',
      category: 'follow_up',
      question: 'what about March?',
      previous: {
        question: 'How much VAT did we pay on purchases in February?',
        route: 'EXACT',
      },
      expected: 'EXACT',
    },
  ];
}
