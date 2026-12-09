import { detectQuestionLanguage } from './assistant-language';

/**
 * The documents, the help guides and the full-text index are French. An
 * English question still finds a document by meaning, because the embeddings
 * are multilingual, but none of its words matches a French keyword: "invoice"
 * never matches "facture". These French equivalents are added to the keyword
 * side of the search only; the question sent to the model is unchanged.
 */
const GLOSSARY: Array<[RegExp, string]> = [
  // Documents and their fields
  [/\binvoices?\b/, 'facture'],
  [/\bcredit notes?\b/, 'avoir'],
  [/\b(purchases?|bought|buy|buying)\b/, 'achat'],
  [/\b(sales?|sold|sell|selling)\b/, 'vente'],
  [/\b(suppliers?|vendors?|sellers?)\b/, 'fournisseur'],
  [/\b(customers?|buyers?)\b/, 'client'],
  [/\b(bank )?statements?\b/, 'relevé bancaire'],
  [/\bbank\b/, 'banque'],
  [/\b(transfers?|wires?)\b/, 'virement'],
  [/\bdirect debits?\b/, 'prélèvement'],
  [/\b(payments?|paid|pay|settlements?)\b/, 'paiement règlement'],
  [/\b(due dates?|due|deadlines?)\b/, 'échéance'],
  [/\bunit prices?\b/, 'prix unitaire'],
  [/\b(quantity|quantities|qty)\b/, 'quantité'],
  [/\b(items?|lines?|products?|articles?)\b/, 'désignation article'],
  [/\b(vat|value added tax)\b/, 'tva'],
  [/\bstamp( duty)?\b/, 'timbre fiscal'],
  [/\b(excl(uding)?\.? tax|before tax|pre tax|net amount)\b/, 'hors taxe ht'],
  [/\b(incl(uding)?\.? tax|gross amount|grand total)\b/, 'ttc'],
  [/\bwithholding( tax)?\b/, 'retenue à la source'],
  [/\bdiscounts?\b/, 'remise'],
  [/\bopening balance\b/, 'solde initial'],
  [/\bclosing balance\b/, 'solde final'],
  [/\bbalances?\b/, 'solde'],
  [
    /\b(tax (id|number|identification)|fiscal (id|number))\b/,
    'matricule fiscal',
  ],
  [/\b(rib|iban|bank details|account number)\b/, 'rib'],
  [/\baddress(es)?\b/, 'adresse'],
  [/\b(phone|telephone)\b/, 'téléphone'],
  [/\b(subscription|plan)\b/, 'abonnement'],
  [/\bspeed\b/, 'débit'],
  [/\b(consulting|advisory|consultancy)\b/, 'conseil'],
  [/\b(office supplies|stationery|paper)\b/, 'fournitures bureau papier'],
  [/\b(toner|ink|cartridges?)\b/, 'toner encre cartouche'],
  [/\bbinders?\b/, 'classeur'],
  [/\b(salary|salaries|wages?)\b/, 'salaire'],
  [/\bmanager\b/, 'gérant'],
  [/\brent\b/, 'loyer'],
  [/\belectricity\b/, 'électricité'],
  [/\bfuel\b/, 'carburant'],
  [/\binsurance\b/, 'assurance'],
  // The app
  [/\b(uploads?|uploading|scan)\b/, 'déposer téléverser document'],
  [/\b(read with ai|extract(ion|ed)?)\b/, 'extraction lire avec ia'],
  [/\b(client files?|dossiers?)\b/, 'dossier'],
  [/\b(invite|invitation|invited)\b/, 'inviter'],
  [
    /\b(team|members?|colleagues?|workers?|staff|employees?)\b/,
    'équipe collaborateur',
  ],
  [/\b(roles?|permissions?|access)\b/, 'rôle permission accès'],
  [/\b(tasks?|assign(ed)?)\b/, 'tâche affecter'],
  [/\b(time tracking|timer|timesheets?|time|hours)\b/, 'temps chronomètre'],
  [/\b(approve|approval|validate)\b/, 'approuver valider'],
  [/\b(profitab\w*|margins?|profit)\b/, 'rentabilité marge'],
  [
    /\b(hourly (rate|cost)|cost of (a|my|the) \w+|salary cost)\b/,
    'coût collaborateur rentabilité',
  ],
  [/\bcosts?\b/, 'coût'],
  [
    /\b(new client file|create a client file|new file)\b/,
    'nouveau dossier créer dossier',
  ],
  [
    /\b(read by (the )?ai|ai read\w*|data read|check (the )?(data|extraction))\b/,
    'vérifier données contrôler extraction',
  ],
  [/\b(assistant|chatbot)\b/, 'assistant fiscora'],
  [/\b(accountant|accounting firm)\b/, 'contacter comptable'],
  [/\bfees?\b/, 'honoraires'],
  [/\b(reconcil\w*|matching)\b/, 'rapprochement'],
  [/\b(journal entr(y|ies)|bookkeeping|posting)\b/, 'écriture comptabiliser'],
  [/\bjournals?\b/, 'journal'],
  [/\b(general )?ledger\b/, 'grand livre'],
  [/\btrial balance\b/, 'balance'],
  [/\bchart of accounts\b/, 'plan comptable'],
  [/\blettering\b/, 'lettrage'],
  [
    /\b(close|closing|lock|locking|lock the period)\b/,
    'clôture verrouiller période',
  ],
  [
    /\b(file|filing|submit|declare|declaring|pay|paying)\b[a-z ]{0,20}\btax(es)?\b/,
    'déposer déclaration mensuelle',
  ],
  [/\b(tax filing|taxes)\b/, 'déclaration mensuelle tva'],
  [/\b(vat return|tax returns?|declarations?|returns?)\b/, 'déclaration'],
  [/\bmonthly\b/, 'mensuelle'],
  [/\b(tax calendar|obligations?)\b/, 'obligation calendrier fiscal'],
  [/\b(annual tax|corporate tax)\b/, 'fiscal annuel'],
  [/\b(payroll|payslips?|cnss)\b/, 'paie bulletin cnss'],
  [/\b(fixed assets?|depreciation)\b/, 'immobilisation amortissement'],
  [
    /\b(financial statements|balance sheet|income statement)\b/,
    'états financiers bilan',
  ],
  [
    /\b(foreign trade|exchange rates?|currenc(y|ies))\b/,
    'commerce extérieur devise',
  ],
  [/\bquality\b/, 'qualité'],
  [/\bportal\b/, 'portail client'],
  [/\b(messages?|chat)\b/, 'message cabinet'],
  [/\bnotifications?\b/, 'notification'],
  [/\b(password|profile)\b/, 'mot de passe profil'],
  [/\b(requests?|requesting|ask (the )?client)\b/, 'demander pièce'],
  [/\bmissing (documents?|files?|invoices?)\b/, 'document manquant'],
  [/\b(without an? account|no account)\b/, 'client sans compte'],
  [/\b(migrat\w*|import(ing)?)\b/, 'migration import'],
  [/\b(quotes?|estimates?)\b/, 'devis'],
  [/\bdelivery notes?\b/, 'bon de livraison'],
  [/\b(dashboard|my day)\b/, 'tableau de bord ma journée'],
  [/\baudit log\b/, 'journal audit'],
  [/\b(teif|el fatoora|e invoic\w*|electronic invoic\w*)\b/, 'teif el fatoora'],
  [/\b(sign|signs|signing|signature|certificate)\b/, 'signer certificat'],
];

function plain(value: string) {
  return value
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ');
}

/** French words to search with, or '' when the question is not English. */
export function frenchSearchHints(question: string): string {
  if (detectQuestionLanguage(question) !== 'en') return '';
  const text = ` ${plain(question)} `;
  const hints = new Set<string>();
  for (const [pattern, french] of GLOSSARY) {
    if (pattern.test(text)) hints.add(french);
  }
  return [...hints].join(' ');
}

/** The text used for French keyword matching: the question plus its hints. */
export function withFrenchSearchHints(question: string): string {
  const hints = frenchSearchHints(question);
  return hints ? `${question}\n${hints}` : question;
}
