import { generateKeyPairSync, X509Certificate } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import forge from 'node-forge';
import { validateXML } from 'xmllint-wasm';
import {
  BusinessInvoiceKind,
  BusinessInvoiceStatus,
  BusinessInvoiceType,
  type BusinessInvoice,
  type ClientDossier,
} from '../database/entities';
import {
  buildTeifXml,
  normalizeTeifIdentifier,
  percent,
  teifIdentifierType,
  teifProblems,
  type TeifExportInput,
} from './teif';
import {
  checkTeifSignature,
  issuerSerialV2,
  readPkcs12,
  signTeif,
  TeifSignatureError,
} from './teif-signature';

const schema = readFileSync(
  join(__dirname, 'teif-schema', 'teif-1.8.8-withoutSig.xsd'),
  'utf8',
);

function validateTeif(xml: string) {
  return validateXML({
    xml: { fileName: 'invoice.xml', contents: xml },
    schema: { fileName: 'teif.xsd', contents: schema },
  });
}

async function expectValidTeif(xml: string) {
  const result = await validateTeif(xml);
  expect(result.errors.map((error) => error.message)).toEqual([]);
  expect(result.valid).toBe(true);
}

function dossier(overrides: Partial<ClientDossier> = {}) {
  return {
    legalName: 'Atlas Commerce SARL',
    taxIdentifier: '1234567A/A/M/000',
    ...overrides,
  } as ClientDossier;
}

/**
 * Two lines computed as Fiscora computes them:
 * 2 x 500.000 with 10 % discount and 1 % FODEC, VAT 19 % on 909.000;
 * 1 x 100.000 at 7 % VAT; stamp duty 1.000.
 */
function invoice(overrides: Partial<BusinessInvoice> = {}) {
  return {
    type: BusinessInvoiceType.Sale,
    kind: BusinessInvoiceKind.Invoice,
    status: BusinessInvoiceStatus.Posted,
    number: 'V-2026-014',
    invoiceDate: '2026-09-08',
    dueDate: '2026-10-08',
    currencyCode: 'TND',
    thirdPartyName: 'Carthage Equipements & Fils',
    thirdPartyTaxIdentifier: '7654321 B/P/C/000',
    thirdParty: {
      address: 'Rue du Lac Malaren, Tunis 1053',
      taxIdentifier: null,
    },
    netAmount: '1000.000',
    exciseAmount: '0.000',
    fodecAmount: '9.000',
    vatAmount: '179.710',
    stampDuty: '1.000',
    grossAmount: '1189.710',
    lines: [
      {
        description: 'Climatiseur 12000 BTU <installation incluse>',
        quantity: '2.000',
        unitPrice: '500.000',
        discountRate: '0.10000',
        vatRate: '0.19000',
        fodecRate: '0.01000',
        exciseRate: null,
        netAmount: '900.000',
        fodecAmount: '9.000',
        exciseAmount: '0.000',
        vatAmount: '172.710',
        account: { code: '707100' },
      },
      {
        description: 'Mise en service',
        quantity: '1.000',
        unitPrice: '100.000',
        discountRate: '0.00000',
        vatRate: '0.07000',
        fodecRate: null,
        exciseRate: null,
        netAmount: '100.000',
        fodecAmount: '0.000',
        exciseAmount: '0.000',
        vatAmount: '7.000',
        account: { code: '706000' },
      },
    ],
    ...overrides,
  } as unknown as BusinessInvoice;
}

function input(overrides: Partial<TeifExportInput> = {}): TeifExportInput {
  return { dossier: dossier(), invoice: invoice(), ...overrides };
}

describe('TEIF export', () => {
  it('produces a document that the TEIF 1.8.8 schema accepts', async () => {
    const source = input();
    expect(teifProblems(source)).toEqual([]);
    await expectValidTeif(buildTeifXml(source));
  });

  it('is checked by a schema that does reject malformed TEIF', async () => {
    const xml = buildTeifXml(input());
    const wrongVersion = await validateTeif(
      xml.replace('version="1.8.8"', 'version="2.0"'),
    );
    const linesBeforeParties = await validateTeif(
      xml.replace(
        /(<PartnerSection>.*<\/PartnerSection>)(<LinSection>.*<\/LinSection>)/,
        '$2$1',
      ),
    );

    expect(wrongVersion.valid).toBe(false);
    expect(linesBeforeParties.valid).toBe(false);
  });

  it('carries the parties, dates, lines and totals of the invoice', () => {
    const xml = buildTeifXml(input());

    expect(xml).toContain('<TEIF version="1.8.8" controlingAgency="TTN">');
    expect(xml).toContain(
      '<MessageSenderIdentifier type="I-01">1234567AAM000</MessageSenderIdentifier>',
    );
    expect(xml).toContain(
      '<MessageRecieverIdentifier type="I-01">7654321BPC000</MessageRecieverIdentifier>',
    );
    expect(xml).toContain('<DocumentType code="I-11">Facture</DocumentType>');
    expect(xml).toContain(
      '<DateText format="ddMMyy" functionCode="I-31">080926</DateText>',
    );
    expect(xml).toContain(
      '<DateText format="ddMMyy" functionCode="I-32">081026</DateText>',
    );
    expect(xml).toContain('Carthage Equipements &amp; Fils');
    expect(xml).toContain('&lt;installation incluse&gt;');
    expect(xml).toContain('<Percentage>10</Percentage>');
    expect(xml).toMatch(
      /amountTypeCode="I-183"[^>]*><Amount currencyIdentifier="TND">500\.000</,
    );
    expect(xml).toMatch(
      /amountTypeCode="I-171"[^>]*><Amount currencyIdentifier="TND">900\.000</,
    );
    expect(xml).toMatch(
      /amountTypeCode="I-180"[^>]*><Amount currencyIdentifier="TND">1189\.710</,
    );
  });

  it('breaks the taxes down by rate, with VAT based on net plus FODEC', () => {
    const xml = buildTeifXml(input());
    const taxes = xml.slice(xml.indexOf('<InvoiceTax>'));

    expect(taxes).toContain(
      '<TaxTypeName code="I-1601">Droit de timbre</TaxTypeName><TaxDetails><TaxRate>0</TaxRate></TaxDetails></Tax><AmountDetails><Moa amountTypeCode="I-178" currencyCodeList="ISO_4217"><Amount currencyIdentifier="TND">1.000</Amount>',
    );
    expect(taxes).toMatch(
      /<TaxRate>19<\/TaxRate>.*?I-177.*?>909\.000<.*?I-178.*?>172\.710</,
    );
    expect(taxes).toMatch(
      /<TaxRate>7<\/TaxRate>.*?I-177.*?>100\.000<.*?I-178.*?>7\.000</,
    );
    expect(taxes).toMatch(
      /code="I-162">FODEC.*?<TaxRate>1<\/TaxRate>.*?I-177.*?>900\.000<.*?I-178.*?>9\.000</,
    );
    expect(taxes).not.toContain('I-161');
  });

  it('exports a credit note with the reference of the corrected invoice', async () => {
    const source = input({
      invoice: invoice({
        kind: BusinessInvoiceKind.CreditNote,
        number: 'AV-2026-002',
      }),
      originalInvoice: { number: 'V-2026-014', invoiceDate: '2026-09-08' },
    });
    const xml = buildTeifXml(source);

    expect(xml).toContain(
      '<DocumentType code="I-12">Facture d’avoir</DocumentType>',
    );
    expect(xml).toContain('<Reference refID="I-89">V-2026-014</Reference>');
    await expectValidTeif(xml);
  });

  it('identifies an individual client by national ID card', async () => {
    const source = input({
      invoice: invoice({
        thirdPartyName: 'Nour Ben Salah',
        thirdPartyTaxIdentifier: '04801333',
        thirdParty: null,
      }),
    });
    const xml = buildTeifXml(source);

    expect(xml).toContain(
      '<PartnerIdentifier type="I-02">04801333</PartnerIdentifier><PartnerName nameType="Physical">',
    );
    await expectValidTeif(xml);
  });

  it('explains why an invoice cannot be exported', () => {
    expect(
      teifProblems(
        input({ invoice: invoice({ type: BusinessInvoiceType.Purchase }) }),
      ),
    ).toEqual([
      'L’export TEIF concerne uniquement les factures de vente émises par le dossier.',
    ]);
    expect(
      teifProblems(
        input({ invoice: invoice({ status: BusinessInvoiceStatus.Draft }) }),
      ),
    ).toEqual([
      'Validez ou comptabilisez la facture avant de l’exporter en TEIF.',
    ]);
    expect(
      teifProblems(input({ invoice: invoice({ currencyCode: 'EUR' }) })),
    ).toHaveLength(1);
    expect(
      teifProblems(input({ dossier: dossier({ taxIdentifier: null }) })),
    ).toEqual([
      'Renseignez une matricule fiscale valide pour le dossier (format 1234567A/A/M/000).',
    ]);
    expect(
      teifProblems(
        input({ invoice: invoice({ thirdPartyTaxIdentifier: 'ABC' }) }),
      ),
    ).toEqual([
      'Renseignez la matricule fiscale ou le numéro CIN du client de la facture.',
    ]);
    expect(
      teifProblems(
        input({ invoice: invoice({ kind: BusinessInvoiceKind.CreditNote }) }),
      ),
    ).toEqual(['Rattachez l’avoir à la facture qu’il corrige.']);
    expect(
      teifProblems(input({ invoice: invoice({ grossAmount: '1189.000' }) })),
    ).toEqual([
      'Les totaux de la facture ne correspondent pas à ses lignes ; recalculez-la avant l’export.',
    ]);
  });

  it('normalizes identifiers and rates to the TEIF notation', () => {
    expect(normalizeTeifIdentifier(' 1234567a/a/m/000 ')).toBe('1234567AAM000');
    expect(teifIdentifierType('1234567AAM000')).toBe('I-01');
    expect(teifIdentifierType('1234567IAM000')).toBeNull();
    expect(teifIdentifierType('1234567AAM001')).toBeNull();
    expect(teifIdentifierType('04801333')).toBe('I-02');
    expect(percent('0.19000')).toBe('19');
    expect(percent('0.12500')).toBe('12.5');
    expect(percent('0.00000')).toBe('0');
    expect(percent(null)).toBe('0');
  });
});

const fixture = (name: string) =>
  readFileSync(join(__dirname, 'teif-schema', name), 'utf8');

/** A PKCS#12 file with a self-signed test certificate (not accepted by TTN). */
function testCertificate(
  password: string,
  validity = { from: new Date('2026-01-01'), to: new Date('2027-01-01') },
) {
  const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const privateKey = forge.pki.privateKeyFromPem(
    pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  );
  const cert = forge.pki.createCertificate();
  cert.publicKey = forge.pki.publicKeyFromPem(
    pair.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
  );
  cert.serialNumber = '0a1b2c3d';
  cert.validity.notBefore = validity.from;
  cert.validity.notAfter = validity.to;
  const name = [
    { name: 'commonName', value: 'Atlas Commerce SARL (test)' },
    { name: 'countryName', value: 'TN' },
  ];
  cert.setSubject(name);
  cert.setIssuer(name);
  cert.sign(privateKey, forge.md.sha256.create());
  const p12 = forge.pkcs12.toPkcs12Asn1(privateKey, [cert], password, {
    algorithm: '3des',
  });
  return Buffer.from(forge.asn1.toDer(p12).getBytes(), 'binary');
}

describe('TEIF signature', () => {
  const now = new Date('2026-09-08T10:15:00Z');
  const p12 = testCertificate('test-pass');
  const signed = signTeif(
    buildTeifXml(input()),
    readPkcs12(p12, 'test-pass', now),
    now,
  );

  it('verifies TTN’s own signed example the same way TTN computes it', () => {
    const example = fixture('ttn-signed-example.xml');
    expect(checkTeifSignature(example)).toMatchObject({
      documentDigest: true,
      propertiesDigest: true,
      signatureValue: true,
    });
    const certificate = new X509Certificate(
      Buffer.from(
        /<ds:X509Certificate>([^<]+)</.exec(example)![1].replace(/\s+/g, ''),
        'base64',
      ),
    );
    expect(example).toContain(
      `<xades:IssuerSerialV2>${issuerSerialV2(certificate)}</xades:IssuerSerialV2>`,
    );
  });

  it('signs an export so that both digests and the signature verify', () => {
    expect(checkTeifSignature(signed)).toEqual({
      documentDigest: true,
      propertiesDigest: true,
      signatureValue: true,
      signer: 'CN=Atlas Commerce SARL (test), C=TN',
    });
  });

  it('follows the TTN supplier signature structure', async () => {
    expect(signed).toContain(
      '<ds:Signature xmlns:ds="http://www.w3.org/2000/09/xmldsig#" Id="SigFrs">',
    );
    expect(signed).toContain(
      '<ds:CanonicalizationMethod Algorithm="http://www.w3.org/2001/10/xml-exc-c14n#"/>',
    );
    expect(signed).toContain(
      '<ds:SignatureMethod Algorithm="http://www.w3.org/2001/04/xmldsig-more#rsa-sha256"/>',
    );
    expect(signed).toContain(
      '<ds:XPath>not(ancestor-or-self::ds:Signature)</ds:XPath>',
    );
    expect(signed).toContain(
      '<ds:XPath>not(ancestor-or-self::RefTtnVal)</ds:XPath>',
    );
    expect(signed).toContain('URI="#xades-SigFrs"');
    expect(signed).toContain(
      '<xades:SigningTime>2026-09-08T10:15:00Z</xades:SigningTime>',
    );
    expect(signed).toContain(
      '<xades:Identifier Qualifier="OIDasURN">urn:2.16.788.1.2.1</xades:Identifier>',
    );
    expect(signed.endsWith('</ds:Signature></TEIF>\n')).toBe(true);

    const result = await validateXML({
      xml: { fileName: 'signed.xml', contents: signed },
      schema: {
        fileName: 'teif.xsd',
        contents: fixture('teif-1.8.8-withSig.xsd'),
      },
      preload: {
        fileName: 'xmldsig-core-schema.xsd',
        contents: fixture('xmldsig-core-schema.xsd'),
      },
    });
    expect(result.errors.map((error) => error.message)).toEqual([]);
    expect(result.valid).toBe(true);
  });

  it('detects any change made after signing', () => {
    const amount = checkTeifSignature(
      signed.replace('>1189.710<', '>1189.000<'),
    );
    expect(amount.documentDigest).toBe(false);

    const time = checkTeifSignature(
      signed.replace('2026-09-08T10:15:00Z', '2026-09-09T10:15:00Z'),
    );
    expect(time.propertiesDigest).toBe(false);
  });

  it('refuses a wrong password, an expired certificate or a signed file', () => {
    expect(() => readPkcs12(p12, 'wrong', now)).toThrow(
      'Le certificat ne peut pas être ouvert : vérifiez le fichier .p12 et son mot de passe.',
    );
    expect(() =>
      readPkcs12(Buffer.from('not a certificate'), 'x', now),
    ).toThrow(TeifSignatureError);
    const expired = testCertificate('pass', {
      from: new Date('2024-01-01'),
      to: new Date('2025-01-01'),
    });
    expect(() => readPkcs12(expired, 'pass', now)).toThrow(
      'Le certificat de signature a expiré ou n’est pas encore valide.',
    );
    expect(() =>
      signTeif(signed, readPkcs12(p12, 'test-pass', now), now),
    ).toThrow('La facture TEIF est déjà signée.');
  });
});
