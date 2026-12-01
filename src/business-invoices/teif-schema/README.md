# TEIF schema used by the tests

`teif-1.8.8-withoutSig.xsd` is the unsigned TEIF 1.8.8 schema published by
Tunisie TradeNet (TTN) for El Fatoora, converted to XSD 1.0 so that libxml can
load it. The conversion only removes the XSD 1.1 assertions; the matricule
fiscal check they carried is enforced in `../teif.ts`.

Source of this XSD 1.0 copy: the MIT-licensed
[`ayoubgaouet/tn-einvoice-validator`](https://github.com/ayoubgaouet/tn-einvoice-validator)
package, `resources/xsd/teif-1.8.8-withoutSig.xsd`, which keeps the original TTN
files alongside it.

`teif.spec.ts` validates every generated export against this schema. The file
is a test fixture and is not used at runtime.
