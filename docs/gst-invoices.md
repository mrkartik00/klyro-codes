# GST invoices

Admin → **Invoices** builds GST tax invoices on the Klyro letterhead and saves them in MongoDB
(`Invoice` documents with `kind: 'custom'`). The invoices that Klyro creates by itself when a quote is
accepted or a milestone is approved keep `kind: 'auto'` and are not affected.

## One-time setup (Admin → Settings)
- **Business profile → GST details**: legal name, GSTIN, PAN, state, default SAC (998314), authorised signatory, address.
- **Payment details**: bank account text printed at the bottom of the invoice.
An invoice cannot be issued until the profile has a valid GSTIN, a state and an address.

## Lifecycle
| Step | What happens |
| --- | --- |
| Draft | Editable, number is `DRAFT-xxxxxxxx`, PDF carries a DRAFT watermark. Deleting a draft leaves no gap in numbering. |
| Issue | Takes the next number for the Indian financial year (`KLY/26-27/0001`, April to March, resets every 1 April) inside a transaction, copies the Klyro profile and bank details onto the invoice, locks it (status `sent`). |
| Email | Sends the PDF to the client's email as an attachment (Brevo). |
| Mark paid | Records a payment (full or part). |
| Void | Only unpaid issued invoices. The number stays on record and is never reused. |

## Tax rules implemented
- Supplier state = the state of Klyro's GSTIN. Place of supply = chosen state, else the client's state (from the client GSTIN).
- Same state: CGST + SGST (half each). Different state: IGST. 0% lines charge no tax.
- Prices can include or exclude GST. Amounts are whole paise and totals are always recomputed on the server (`shared/src/gst.js`).
- Printed: both GSTINs, number, date, place of supply, reverse charge, SAC per line, taxable value, tax split, total in words, signatory.
- Not implemented: e-invoicing (IRN/QR, only needed above the turnover threshold), credit notes, TDS. Confirm requirements with your CA.

## API (all under `/api/v1/admin/billing`, admin + 2FA)
`GET /invoices?kind=custom`, `POST /invoices`, `GET|PATCH|DELETE /invoices/:id`, `POST /invoices/:id/issue|void|send|mark-paid`,
`GET /invoices/:id/pdf[?download=1]`, `POST /invoices/preview` (renders the PDF for an unsaved form, writes nothing).
