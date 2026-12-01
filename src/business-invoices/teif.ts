import {
  BusinessInvoiceKind,
  BusinessInvoiceStatus,
  BusinessInvoiceType,
  type BusinessInvoice,
  type ClientDossier,
} from '../database/entities';
import { fromMillimes, toMillimes } from '../common/money';

/**
 * TEIF export (Tunisian Electronic Invoice Format), the XML that El Fatoora
 * expects, following TTN schema 1.8.8 and the TEIF V2.0 implementation guide.
 *
 * The file is not signed: submission to TTN needs the issuer's TTN membership
 * and an XAdES signature with an ANCE/TunTrust certificate, which happen
 * outside Fiscora. Codes come from Annexe A of the guide (I-0 identifiers,
 * I-1 document types, I-16 taxes, I-17 amounts).
 */
export const TEIF_VERSION = '1.8.8';

/** Matricule fiscal as the XSD 1.8.8 assertion accepts it (I-01). */
const TUNISIAN_TAX_ID = /^[0-9]{7}[ABCDEFGHJKLMNPQRSTVWXYZ][ABDNP][CMNP]000$/;
/** National identity card number (I-02). */
const NATIONAL_ID = /^[0-9]{8}$/;

export type TeifIdentifierType = 'I-01' | 'I-02';

export function normalizeTeifIdentifier(value?: string | null) {
  return value?.replace(/[\s./-]/g, '').toUpperCase() ?? '';
}

export function teifIdentifierType(value: string): TeifIdentifierType | null {
  if (TUNISIAN_TAX_ID.test(value)) return 'I-01';
  if (NATIONAL_ID.test(value)) return 'I-02';
  return null;
}

export interface TeifExportInput {
  dossier: ClientDossier;
  invoice: BusinessInvoice;
  /** Number and date of the invoice a credit note corrects. */
  originalInvoice?: { number: string; invoiceDate: string } | null;
}

/**
 * Reasons the invoice cannot be exported, as fixed French sentences that the
 * interface translates. An empty list means the export can be built.
 */
export function teifProblems({
  dossier,
  invoice,
  originalInvoice,
}: TeifExportInput): string[] {
  const problems: string[] = [];
  if (invoice.type !== BusinessInvoiceType.Sale)
    problems.push(
      'L’export TEIF concerne uniquement les factures de vente émises par le dossier.',
    );
  if (
    invoice.status !== BusinessInvoiceStatus.Validated &&
    invoice.status !== BusinessInvoiceStatus.Posted
  )
    problems.push(
      'Validez ou comptabilisez la facture avant de l’exporter en TEIF.',
    );
  if (invoice.currencyCode !== 'TND')
    problems.push(
      'L’export TEIF couvre les factures en dinars (TND) ; les factures en devise ne sont pas encore prises en charge.',
    );
  if (
    teifIdentifierType(normalizeTeifIdentifier(dossier.taxIdentifier)) !==
    'I-01'
  )
    problems.push(
      'Renseignez une matricule fiscale valide pour le dossier (format 1234567A/A/M/000).',
    );
  if (!teifIdentifierType(normalizeTeifIdentifier(buyerIdentifier(invoice))))
    problems.push(
      'Renseignez la matricule fiscale ou le numéro CIN du client de la facture.',
    );
  if (!invoice.lines?.length)
    problems.push('La facture ne contient aucune ligne.');
  if (invoice.number.trim().length > 70)
    problems.push('Le numéro de facture dépasse 70 caractères.');
  if (invoice.kind === BusinessInvoiceKind.CreditNote && !originalInvoice)
    problems.push('Rattachez l’avoir à la facture qu’il corrige.');
  if (invoice.lines?.length && !totalsAreConsistent(invoice))
    problems.push(
      'Les totaux de la facture ne correspondent pas à ses lignes ; recalculez-la avant l’export.',
    );
  if (
    invoice.lines?.some(
      (line) =>
        percent(line.vatRate).length > 5 ||
        percent(line.discountRate).length > 5,
    )
  )
    problems.push('Un taux de TVA ou de remise a trop de décimales pour TEIF.');
  return problems;
}

/** Builds the unsigned TEIF document. Call teifProblems first. */
export function buildTeifXml({
  dossier,
  invoice,
  originalInvoice,
}: TeifExportInput): string {
  const seller = normalizeTeifIdentifier(dossier.taxIdentifier);
  const buyer = normalizeTeifIdentifier(buyerIdentifier(invoice));
  const buyerType = teifIdentifierType(buyer)!;
  const creditNote = invoice.kind === BusinessInvoiceKind.CreditNote;
  const lines = [...invoice.lines];

  const dates = [
    dateText('I-31', invoice.invoiceDate),
    invoice.dueDate ? dateText('I-32', invoice.dueDate) : '',
  ].join('');

  const reference =
    creditNote && originalInvoice
      ? `<DocumentReferences><DocumentReference><Reference refID="I-89">${xml(
          originalInvoice.number,
        )}</Reference><ReferenceDate>${dateText(
          'I-31',
          originalInvoice.invoiceDate,
        )}</ReferenceDate></DocumentReference></DocumentReferences>`
      : '';

  const buyerAddress = invoice.thirdParty?.address?.trim();
  const partners =
    partner('I-62', 'I-01', seller, dossier.legalName, null) +
    partner('I-64', buyerType, buyer, invoice.thirdPartyName, buyerAddress);

  const lineXml = lines
    .map((line, index) => {
      const discount = percent(line.discountRate);
      const itemCode = (line.account?.code || String(index + 1)).slice(0, 35);
      return (
        `<Lin><ItemIdentifier>${index + 1}</ItemIdentifier>` +
        `<LinImd lang="fr"><ItemCode>${xml(itemCode)}</ItemCode><ItemDescription>${xml(
          line.description,
        )}</ItemDescription></LinImd>` +
        `<LinQty><Quantity measurementUnit="UNIT">${amount(line.quantity)}</Quantity></LinQty>` +
        tax('LinTax', 'I-1602', 'TVA', percent(line.vatRate)) +
        (discount !== '0'
          ? `<LinAlc><Alc allowanceCode="I-151"><SpecialServices lang="fr">Remise</SpecialServices></Alc><Pcd><Percentage>${discount}</Percentage><PercentageBasis>100</PercentageBasis></Pcd></LinAlc>`
          : '') +
        `<LinMoa>${moa('MoaDetails', 'I-183', line.unitPrice)}${moa(
          'MoaDetails',
          'I-171',
          line.netAmount,
        )}</LinMoa></Lin>`
      );
    })
    .join('');

  const net = toMillimes(invoice.netAmount);
  const excise = toMillimes(invoice.exciseAmount);
  const fodec = toMillimes(invoice.fodecAmount);
  const vat = toMillimes(invoice.vatAmount);
  const totals =
    moa('AmountDetails', 'I-176', invoice.netAmount) +
    moa('AmountDetails', 'I-182', fromMillimes(net + excise + fodec)) +
    moa('AmountDetails', 'I-181', fromMillimes(vat + excise + fodec)) +
    moa('AmountDetails', 'I-180', invoice.grossAmount);

  const taxes: string[] = [];
  if (toMillimes(invoice.stampDuty) !== 0n)
    taxes.push(
      taxDetail('I-1601', 'Droit de timbre', '0', null, invoice.stampDuty),
    );
  // VAT is charged on the net amount plus FODEC and consumption duty.
  for (const group of groupByRate(lines, (line) => line.vatRate)) {
    const base = sum(
      group.lines,
      (line) =>
        toMillimes(line.netAmount) +
        toMillimes(line.exciseAmount) +
        toMillimes(line.fodecAmount),
    );
    taxes.push(
      taxDetail(
        'I-1602',
        'TVA',
        group.rate,
        fromMillimes(base),
        fromMillimes(sum(group.lines, (line) => toMillimes(line.vatAmount))),
      ),
    );
  }
  const otherTaxes: Array<{
    code: string;
    label: string;
    rateOf: (line: Line) => string | null;
    amountOf: (line: Line) => string;
  }> = [
    {
      code: 'I-162',
      label: 'FODEC',
      rateOf: (line) => line.fodecRate,
      amountOf: (line) => line.fodecAmount,
    },
    {
      code: 'I-161',
      label: 'Droit de consommation',
      rateOf: (line) => line.exciseRate,
      amountOf: (line) => line.exciseAmount,
    },
  ];
  for (const { code, label, rateOf, amountOf } of otherTaxes) {
    const taxed = lines.filter((line) => toMillimes(amountOf(line)) !== 0n);
    for (const group of groupByRate(taxed, rateOf)) {
      taxes.push(
        taxDetail(
          code,
          label,
          group.rate,
          fromMillimes(sum(group.lines, (line) => toMillimes(line.netAmount))),
          fromMillimes(sum(group.lines, (line) => toMillimes(amountOf(line)))),
        ),
      );
    }
  }

  return (
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<TEIF version="${TEIF_VERSION}" controlingAgency="TTN">` +
    `<InvoiceHeader><MessageSenderIdentifier type="I-01">${seller}</MessageSenderIdentifier>` +
    `<MessageRecieverIdentifier type="${buyerType}">${buyer}</MessageRecieverIdentifier></InvoiceHeader>` +
    `<InvoiceBody><Bgm><DocumentIdentifier>${xml(invoice.number.trim())}</DocumentIdentifier>` +
    `<DocumentType code="${creditNote ? 'I-12' : 'I-11'}">${
      creditNote ? 'Facture d’avoir' : 'Facture'
    }</DocumentType>${reference}</Bgm>` +
    `<Dtm>${dates}</Dtm>` +
    `<PartnerSection>${partners}</PartnerSection>` +
    `<LinSection>${lineXml}</LinSection>` +
    `<InvoiceMoa>${totals}</InvoiceMoa>` +
    `<InvoiceTax>${taxes.join('')}</InvoiceTax>` +
    `</InvoiceBody></TEIF>\n`
  );
}

type Line = BusinessInvoice['lines'][number];

function buyerIdentifier(invoice: BusinessInvoice) {
  return invoice.thirdPartyTaxIdentifier || invoice.thirdParty?.taxIdentifier;
}

/** Line sums must equal the stored totals, and the total must add up. */
function totalsAreConsistent(invoice: BusinessInvoice) {
  const lines = invoice.lines;
  const of = (pick: (line: Line) => string) =>
    sum(lines, (line) => toMillimes(pick(line)));
  const net = toMillimes(invoice.netAmount);
  const excise = toMillimes(invoice.exciseAmount);
  const fodec = toMillimes(invoice.fodecAmount);
  const vat = toMillimes(invoice.vatAmount);
  return (
    of((line) => line.netAmount) === net &&
    of((line) => line.exciseAmount) === excise &&
    of((line) => line.fodecAmount) === fodec &&
    of((line) => line.vatAmount) === vat &&
    net + excise + fodec + vat + toMillimes(invoice.stampDuty) ===
      toMillimes(invoice.grossAmount)
  );
}

function partner(
  functionCode: string,
  type: TeifIdentifierType,
  identifier: string,
  name: string,
  address: string | null | undefined,
) {
  const adresses = address
    ? `<PartnerAdresses lang="fr"><AdressDescription>${xml(
        address.slice(0, 500),
      )}</AdressDescription><Country codeList="ISO_3166-1">TN</Country></PartnerAdresses>`
    : '';
  return (
    `<PartnerDetails functionCode="${functionCode}"><Nad>` +
    `<PartnerIdentifier type="${type}">${identifier}</PartnerIdentifier>` +
    `<PartnerName nameType="${type === 'I-01' ? 'Qualification' : 'Physical'}">${xml(
      name.trim().slice(0, 200),
    )}</PartnerName>${adresses}</Nad></PartnerDetails>`
  );
}

function tax(element: string, code: string, label: string, rate: string) {
  return `<${element}><TaxTypeName code="${code}">${label}</TaxTypeName><TaxDetails><TaxRate>${rate}</TaxRate></TaxDetails></${element}>`;
}

function taxDetail(
  code: string,
  label: string,
  rate: string,
  base: string | null,
  value: string,
) {
  return (
    `<InvoiceTaxDetails>${tax('Tax', code, label, rate)}` +
    (base === null ? '' : moa('AmountDetails', 'I-177', base)) +
    `${moa('AmountDetails', 'I-178', value)}</InvoiceTaxDetails>`
  );
}

function moa(element: string, code: string, value: string) {
  return `<${element}><Moa amountTypeCode="${code}" currencyCodeList="ISO_4217"><Amount currencyIdentifier="TND">${amount(
    value,
  )}</Amount></Moa></${element}>`;
}

function dateText(functionCode: string, isoDate: string) {
  const [year, month, day] = isoDate.slice(0, 10).split('-');
  return `<DateText format="ddMMyy" functionCode="${functionCode}">${day}${month}${year.slice(
    2,
  )}</DateText>`;
}

/** Amount with exactly three decimals, as in TTN's examples. */
function amount(value: string) {
  return fromMillimes(toMillimes(normalizeDecimal(value)));
}

/** Stored rate (0.19000) as a TEIF percentage (19). */
export function percent(rate: string | null | undefined) {
  const [whole, fraction = ''] = normalizeDecimal(rate ?? '0').split('.');
  const scaled =
    BigInt(whole) * 100000n + BigInt(fraction.padEnd(5, '0').slice(0, 5));
  const integer = scaled / 1000n;
  const decimals = (scaled % 1000n)
    .toString()
    .padStart(3, '0')
    .replace(/0+$/, '');
  return decimals ? `${integer}.${decimals}` : `${integer}`;
}

/** Decimal columns may come back with more than three decimals. */
function normalizeDecimal(value: string) {
  const negative = value.trim().startsWith('-');
  const [whole, fraction = ''] = value.trim().replace('-', '').split('.');
  const trimmed = fraction.replace(/0+$/, '');
  const kept = trimmed.length > 3 ? fraction.slice(0, 5) : trimmed.slice(0, 3);
  return `${negative ? '-' : ''}${whole || '0'}${kept ? `.${kept}` : ''}`;
}

/** Lines grouped by tax rate, the rate given as a TEIF percentage. */
function groupByRate(lines: Line[], rateOf: (line: Line) => string | null) {
  const groups = new Map<string, Line[]>();
  for (const line of lines) {
    const rate = percent(rateOf(line));
    groups.set(rate, [...(groups.get(rate) ?? []), line]);
  }
  return [...groups.entries()].map(([rate, items]) => ({ rate, lines: items }));
}

function sum(lines: Line[], pick: (line: Line) => bigint) {
  return lines.reduce((total, line) => total + pick(line), 0n);
}

function xml(value: string) {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}
