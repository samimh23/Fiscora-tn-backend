# TEIF test fixtures

These files are used by `../teif.spec.ts` only; nothing here is loaded at runtime.

| File | Content |
|---|---|
| `teif-1.8.8-withoutSig.xsd` | Unsigned TEIF 1.8.8 schema published by Tunisie TradeNet (TTN) for El Fatoora, converted to XSD 1.0 so that libxml can load it. |
| `teif-1.8.8-withSig.xsd` | The signed variant of the same schema, also converted to XSD 1.0. |
| `xmldsig-core-schema.xsd` | W3C XML Signature schema imported by the signed variant. |
| `ttn-signed-example.xml` | TTN's published signed invoice example, with the indentation between elements removed. Its supplier signature (TnTrust certificate) verifies with `checkTeifSignature`, which shows that Fiscora computes the digests and the signed data the same way TTN does. |

The conversion to XSD 1.0 only removes the XSD 1.1 assertions; the matricule
fiscal check they carried is enforced in `../teif.ts`.

Source of the schemas and the example: the MIT-licensed
[`ayoubgaouet/tn-einvoice-validator`](https://github.com/ayoubgaouet/tn-einvoice-validator)
package (`resources/xsd/` and `tests/Fixtures/valid/signed-supplier-submission.xml`),
which keeps the original TTN files alongside the converted ones.
