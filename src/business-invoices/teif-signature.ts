import {
  createHash,
  createPrivateKey,
  sign,
  verify,
  X509Certificate,
  type KeyObject,
} from 'node:crypto';
import { DOMParser } from '@xmldom/xmldom';
import forge from 'node-forge';
import { ExclusiveCanonicalization } from 'xml-crypto';

/**
 * XAdES-B signature of a TEIF invoice, following TTN's supplier signature
 * specification for El Fatoora: signature "SigFrs", exclusive C14N,
 * RSA-SHA256, an invoice reference that excludes the signature and TTN's
 * RefTtnVal block, and signed XAdES properties.
 *
 * The certificate is read from the PKCS#12 file the user provides for one
 * request; nothing is stored. TTN only accepts certificates issued by
 * TunTrust/ANCE to the issuing company.
 */
const DS = 'http://www.w3.org/2000/09/xmldsig#';
const XADES = 'http://uri.etsi.org/01903/v1.3.2#';
const EXC_C14N = 'http://www.w3.org/2001/10/xml-exc-c14n#';
const RSA_SHA256 = 'http://www.w3.org/2001/04/xmldsig-more#rsa-sha256';
const SHA256 = 'http://www.w3.org/2001/04/xmlenc#sha256';
const XPATH = 'http://www.w3.org/TR/1999/REC-xpath-19991116';

/** Signature policy referenced by TTN's published signed invoice example. */
export const TTN_SIGNATURE_POLICY = {
  identifier: 'urn:2.16.788.1.2.1',
  description: 'Politique de signature de la facture electronique',
  sha256: '3J1oMkha+OAlm9hBNCcAS+/nbKokG8Gf9N3XPipP7yg=',
  uri: 'http://www.tradenet.com.tn/portal/telechargerTelechargement?lien=Politique_de_Signature_de_la_facture_electronique.pdf',
};

/** A problem with the certificate, worded for the user (French, translated by the UI). */
export class TeifSignatureError extends Error {}

export interface TeifSigner {
  privateKey: KeyObject;
  /** DER certificates, the signing certificate first. */
  certificates: Buffer[];
}

/** Opens a .p12/.pfx file and returns its RSA key and certificate chain. */
export function readPkcs12(
  file: Buffer,
  password: string,
  now = new Date(),
): TeifSigner {
  let p12: forge.pkcs12.Pkcs12Pfx;
  try {
    const asn1 = forge.asn1.fromDer(
      forge.util.createBuffer(file.toString('binary')),
    );
    p12 = forge.pkcs12.pkcs12FromAsn1(asn1, password);
  } catch {
    throw new TeifSignatureError(
      'Le certificat ne peut pas être ouvert : vérifiez le fichier .p12 et son mot de passe.',
    );
  }
  const keyBags = [
    ...(p12.getBags({ bagType: forge.pki.oids.pkcs8ShroudedKeyBag })[
      forge.pki.oids.pkcs8ShroudedKeyBag
    ] ?? []),
    ...(p12.getBags({ bagType: forge.pki.oids.keyBag })[
      forge.pki.oids.keyBag
    ] ?? []),
  ];
  const key = keyBags.find((bag) => bag.key)?.key;
  if (!key?.n)
    throw new TeifSignatureError(
      'Le certificat doit contenir une clé privée RSA pour signer la facture.',
    );
  const certificates = (
    p12.getBags({ bagType: forge.pki.oids.certBag })[forge.pki.oids.certBag] ??
    []
  )
    .map((bag) => bag.cert)
    .filter((cert): cert is forge.pki.Certificate => !!cert);
  const signing = certificates.find(
    (cert) =>
      (cert.publicKey as forge.pki.rsa.PublicKey).n?.equals(key.n) ?? false,
  );
  if (!signing)
    throw new TeifSignatureError(
      'Le fichier ne contient pas le certificat correspondant à la clé privée.',
    );
  if (now < signing.validity.notBefore || now > signing.validity.notAfter)
    throw new TeifSignatureError(
      'Le certificat de signature a expiré ou n’est pas encore valide.',
    );
  const der = (cert: forge.pki.Certificate) =>
    Buffer.from(
      forge.asn1.toDer(forge.pki.certificateToAsn1(cert)).getBytes(),
      'binary',
    );
  return {
    privateKey: createPrivateKey(forge.pki.privateKeyToPem(key)),
    certificates: [
      der(signing),
      ...certificates.filter((cert) => cert !== signing).map(der),
    ],
  };
}

/** Adds the supplier signature (Id "SigFrs") to an unsigned TEIF document. */
export function signTeif(
  unsignedXml: string,
  signer: TeifSigner,
  signingTime = new Date(),
): string {
  const unsigned = parse(unsignedXml);
  if (unsigned.getElementsByTagNameNS(DS, 'Signature').length)
    throw new TeifSignatureError('La facture TEIF est déjà signée.');
  const documentDigest = sha256(canonical(unsigned.documentElement));

  const certificate = new X509Certificate(signer.certificates[0]);
  const signature =
    `<ds:Signature xmlns:ds="${DS}" Id="SigFrs"><ds:SignedInfo>` +
    `<ds:CanonicalizationMethod Algorithm="${EXC_C14N}"/>` +
    `<ds:SignatureMethod Algorithm="${RSA_SHA256}"/>` +
    `<ds:Reference Id="r-id-frs" Type="" URI=""><ds:Transforms>` +
    `<ds:Transform Algorithm="${XPATH}"><ds:XPath>not(ancestor-or-self::ds:Signature)</ds:XPath></ds:Transform>` +
    `<ds:Transform Algorithm="${XPATH}"><ds:XPath>not(ancestor-or-self::RefTtnVal)</ds:XPath></ds:Transform>` +
    `<ds:Transform Algorithm="${EXC_C14N}"/></ds:Transforms>` +
    `<ds:DigestMethod Algorithm="${SHA256}"/><ds:DigestValue>${documentDigest}</ds:DigestValue></ds:Reference>` +
    `<ds:Reference Type="http://uri.etsi.org/01903#SignedProperties" URI="#xades-SigFrs"><ds:Transforms>` +
    `<ds:Transform Algorithm="${EXC_C14N}"/></ds:Transforms>` +
    `<ds:DigestMethod Algorithm="${SHA256}"/><ds:DigestValue>@PROPERTIES@</ds:DigestValue></ds:Reference>` +
    `</ds:SignedInfo><ds:SignatureValue Id="value-SigFrs">@SIGNATURE@</ds:SignatureValue>` +
    `<ds:KeyInfo><ds:X509Data>${signer.certificates
      .map(
        (der) =>
          `<ds:X509Certificate>${der.toString('base64')}</ds:X509Certificate>`,
      )
      .join('')}</ds:X509Data></ds:KeyInfo>` +
    `<ds:Object><xades:QualifyingProperties xmlns:xades="${XADES}" Target="#SigFrs">` +
    `<xades:SignedProperties Id="xades-SigFrs"><xades:SignedSignatureProperties>` +
    `<xades:SigningTime>${signingTime.toISOString().slice(0, 19)}Z</xades:SigningTime>` +
    `<xades:SigningCertificateV2><xades:Cert><xades:CertDigest>` +
    `<ds:DigestMethod Algorithm="${SHA256}"/><ds:DigestValue>${createHash(
      'sha256',
    )
      .update(signer.certificates[0])
      .digest('base64')}</ds:DigestValue></xades:CertDigest>` +
    `<xades:IssuerSerialV2>${issuerSerialV2(certificate)}</xades:IssuerSerialV2>` +
    `</xades:Cert></xades:SigningCertificateV2>` +
    `<xades:SignaturePolicyIdentifier><xades:SignaturePolicyId><xades:SigPolicyId>` +
    `<xades:Identifier Qualifier="OIDasURN">${TTN_SIGNATURE_POLICY.identifier}</xades:Identifier>` +
    `<xades:Description>${TTN_SIGNATURE_POLICY.description}</xades:Description></xades:SigPolicyId>` +
    `<xades:SigPolicyHash><ds:DigestMethod Algorithm="${SHA256}"/><ds:DigestValue>${TTN_SIGNATURE_POLICY.sha256}</ds:DigestValue></xades:SigPolicyHash>` +
    `<xades:SigPolicyQualifiers><xades:SigPolicyQualifier><xades:SPURI>${xmlText(
      TTN_SIGNATURE_POLICY.uri,
    )}</xades:SPURI></xades:SigPolicyQualifier></xades:SigPolicyQualifiers>` +
    `</xades:SignaturePolicyId></xades:SignaturePolicyIdentifier></xades:SignedSignatureProperties>` +
    `<xades:SignedDataObjectProperties><xades:DataObjectFormat ObjectReference="#r-id-frs">` +
    `<xades:MimeType>application/octet-stream</xades:MimeType></xades:DataObjectFormat>` +
    `</xades:SignedDataObjectProperties></xades:SignedProperties></xades:QualifyingProperties></ds:Object>` +
    `</ds:Signature>`;

  const end = unsignedXml.lastIndexOf('</TEIF>');
  let signed = unsignedXml.slice(0, end) + signature + unsignedXml.slice(end);
  const properties = parse(signed).getElementsByTagNameNS(
    XADES,
    'SignedProperties',
  )[0];
  signed = signed.replace('@PROPERTIES@', sha256(canonical(properties)));
  const signedInfo = parse(signed).getElementsByTagNameNS(DS, 'SignedInfo')[0];
  const value = sign(
    'sha256',
    Buffer.from(canonical(signedInfo), 'utf8'),
    signer.privateKey,
  ).toString('base64');
  return signed.replace('@SIGNATURE@', value);
}

export interface TeifSignatureCheck {
  documentDigest: boolean;
  propertiesDigest: boolean;
  signatureValue: boolean;
  signer: string;
}

/**
 * Recomputes both digests and checks the signature value with the first
 * certificate. It does not check the certificate chain or its revocation,
 * which TTN does on receipt.
 */
export function checkTeifSignature(xml: string): TeifSignatureCheck {
  const document = parse(xml);
  const signature = document.getElementsByTagNameNS(DS, 'Signature')[0];
  if (!signature)
    throw new TeifSignatureError('La facture TEIF n’est pas signée.');
  const references = signature.getElementsByTagNameNS(DS, 'Reference');
  const expected = (index: number) =>
    references[index].getElementsByTagNameNS(DS, 'DigestValue')[0].textContent;

  const content = parse(xml);
  for (const element of [
    ...Array.from(content.getElementsByTagNameNS(DS, 'Signature')),
    ...Array.from(content.getElementsByTagName('RefTtnVal')),
  ])
    element.parentNode?.removeChild(element);

  const properties = document.getElementsByTagNameNS(
    XADES,
    'SignedProperties',
  )[0];
  const certificate = new X509Certificate(
    Buffer.from(
      signature
        .getElementsByTagNameNS(DS, 'X509Certificate')[0]
        .textContent.replace(/\s+/g, ''),
      'base64',
    ),
  );
  const value = signature
    .getElementsByTagNameNS(DS, 'SignatureValue')[0]
    .textContent.replace(/\s+/g, '');
  return {
    documentDigest: sha256(canonical(content.documentElement)) === expected(0),
    propertiesDigest: sha256(canonical(properties)) === expected(1),
    signatureValue: verify(
      'sha256',
      Buffer.from(
        canonical(signature.getElementsByTagNameNS(DS, 'SignedInfo')[0]),
        'utf8',
      ),
      certificate.publicKey,
      Buffer.from(value, 'base64'),
    ),
    signer: certificate.subject.replace(/\n/g, ', '),
  };
}

/**
 * IssuerSerialV2 of XAdES: the DER IssuerSerial structure (issuer as a
 * directoryName GeneralName, then the serial number), in base64.
 */
export function issuerSerialV2(certificate: X509Certificate) {
  const { asn1 } = forge;
  // Reuse the issuer and serial exactly as encoded in the certificate.
  const cert = asn1.fromDer(
    forge.util.createBuffer(certificate.raw.toString('binary')),
  );
  const tbs = (cert.value as forge.asn1.Asn1[])[0].value as forge.asn1.Asn1[];
  const first = tbs[0].tagClass === asn1.Class.CONTEXT_SPECIFIC ? 1 : 0;
  const serial = tbs[first];
  const issuer = tbs[first + 2];
  const structure = asn1.create(
    asn1.Class.UNIVERSAL,
    asn1.Type.SEQUENCE,
    true,
    [
      asn1.create(asn1.Class.UNIVERSAL, asn1.Type.SEQUENCE, true, [
        asn1.create(asn1.Class.CONTEXT_SPECIFIC, 4, true, [issuer]),
      ]),
      serial,
    ],
  );
  return Buffer.from(asn1.toDer(structure).getBytes(), 'binary').toString(
    'base64',
  );
}

function parse(xml: string) {
  return new DOMParser().parseFromString(xml, 'text/xml');
}

function canonical(node: unknown) {
  return new ExclusiveCanonicalization().process(node as Element, {});
}

function sha256(text: string) {
  return createHash('sha256').update(text, 'utf8').digest('base64');
}

function xmlText(value: string) {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}
