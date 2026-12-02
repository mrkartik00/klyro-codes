// GST invoice maths and validators shared by the API and the admin UI, so the
// totals shown in the builder are always identical to the saved ones.
// Every amount is an integer number of paise (minor units).

/** GST state / UT codes (first two digits of a GSTIN). */
export const INDIAN_STATES = Object.freeze([
  { code: '01', name: 'Jammu and Kashmir' },
  { code: '02', name: 'Himachal Pradesh' },
  { code: '03', name: 'Punjab' },
  { code: '04', name: 'Chandigarh' },
  { code: '05', name: 'Uttarakhand' },
  { code: '06', name: 'Haryana' },
  { code: '07', name: 'Delhi' },
  { code: '08', name: 'Rajasthan' },
  { code: '09', name: 'Uttar Pradesh' },
  { code: '10', name: 'Bihar' },
  { code: '11', name: 'Sikkim' },
  { code: '12', name: 'Arunachal Pradesh' },
  { code: '13', name: 'Nagaland' },
  { code: '14', name: 'Manipur' },
  { code: '15', name: 'Mizoram' },
  { code: '16', name: 'Tripura' },
  { code: '17', name: 'Meghalaya' },
  { code: '18', name: 'Assam' },
  { code: '19', name: 'West Bengal' },
  { code: '20', name: 'Jharkhand' },
  { code: '21', name: 'Odisha' },
  { code: '22', name: 'Chhattisgarh' },
  { code: '23', name: 'Madhya Pradesh' },
  { code: '24', name: 'Gujarat' },
  { code: '26', name: 'Dadra and Nagar Haveli and Daman and Diu' },
  { code: '27', name: 'Maharashtra' },
  { code: '29', name: 'Karnataka' },
  { code: '30', name: 'Goa' },
  { code: '31', name: 'Lakshadweep' },
  { code: '32', name: 'Kerala' },
  { code: '33', name: 'Tamil Nadu' },
  { code: '34', name: 'Puducherry' },
  { code: '35', name: 'Andaman and Nicobar Islands' },
  { code: '36', name: 'Telangana' },
  { code: '37', name: 'Andhra Pradesh' },
  { code: '38', name: 'Ladakh' },
  { code: '97', name: 'Other Territory' },
  { code: '99', name: 'Centre Jurisdiction' },
]);

export const DEFAULT_SAC = '998314'; // IT design and development services
export const DEFAULT_GST_RATE = 18;
export const GST_RATES = Object.freeze([0, 5, 12, 18, 28]);

export const stateByCode = (code) => INDIAN_STATES.find((s) => s.code === String(code ?? '')) ?? null;
export const stateByName = (name) =>
  INDIAN_STATES.find((s) => s.name.toLowerCase() === String(name ?? '').trim().toLowerCase()) ?? null;

/* ------------------------------ GSTIN / PAN ------------------------------ */

const GSTIN_CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const GSTIN_SHAPE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const PAN_SHAPE = /^[A-Z]{5}[0-9]{4}[A-Z]$/;

/** Check character (15th) for the first 14 characters of a GSTIN. */
export function gstinCheckChar(first14) {
  let sum = 0;
  for (let i = 0; i < 14; i += 1) {
    const value = GSTIN_CHARS.indexOf(first14[i]);
    const product = value * (i % 2 === 0 ? 1 : 2);
    sum += Math.floor(product / 36) + (product % 36);
  }
  return GSTIN_CHARS[(36 - (sum % 36)) % 36];
}

export const normalizeGstin = (v) => String(v ?? '').replace(/\s+/g, '').toUpperCase();

/** @returns {{ valid: boolean, reason?: string, stateCode?: string }} */
export function validateGstin(value) {
  const g = normalizeGstin(value);
  if (g.length !== 15) return { valid: false, reason: 'GSTIN must be 15 characters' };
  if (!GSTIN_SHAPE.test(g)) return { valid: false, reason: 'GSTIN format is invalid' };
  if (!stateByCode(g.slice(0, 2))) return { valid: false, reason: 'GSTIN has an unknown state code' };
  if (gstinCheckChar(g.slice(0, 14)) !== g[14]) return { valid: false, reason: 'GSTIN check digit does not match' };
  return { valid: true, stateCode: g.slice(0, 2) };
}

export const stateFromGstin = (gstin) => (validateGstin(gstin).valid ? stateByCode(normalizeGstin(gstin).slice(0, 2)) : null);

export const normalizePan = (v) => String(v ?? '').replace(/\s+/g, '').toUpperCase();
export const validatePan = (v) => PAN_SHAPE.test(normalizePan(v));

/* --------------------------------- Totals -------------------------------- */

/**
 * @param {object} p
 * @param {{description?:string, quantity?:number, unitAmountMinor:number, gstRate?:number}[]} p.items
 * @param {'inclusive'|'exclusive'} [p.taxMode] whether unitAmountMinor already contains GST
 * @param {string} [p.sellerStateCode]
 * @param {string} [p.posStateCode] place of supply
 */
export function computeInvoiceTotals({ items = [], taxMode = 'exclusive', sellerStateCode, posStateCode }) {
  const intra = Boolean(sellerStateCode && posStateCode && sellerStateCode === posStateCode);
  const lines = items.map((item) => {
    const quantity = Number(item.quantity) > 0 ? Number(item.quantity) : 1;
    const rate = Number(item.gstRate) || 0;
    const gross = Math.round(quantity * (Number(item.unitAmountMinor) || 0));
    const taxable = taxMode === 'inclusive' ? Math.round((gross * 100) / (100 + rate)) : gross;
    const tax = taxMode === 'inclusive' ? gross - taxable : Math.round((taxable * rate) / 100);
    const cgst = intra ? Math.floor(tax / 2) : 0;
    const sgst = intra ? tax - cgst : 0;
    const igst = intra ? 0 : tax;
    return { quantity, rate, taxableMinor: taxable, cgstMinor: cgst, sgstMinor: sgst, igstMinor: igst, taxMinor: tax, totalMinor: taxable + tax };
  });
  const sum = (key) => lines.reduce((s, l) => s + l[key], 0);
  const anyTax = lines.some((l) => l.rate > 0);
  return {
    taxType: !anyTax ? 'none' : intra ? 'cgst_sgst' : 'igst',
    lines,
    taxableMinor: sum('taxableMinor'),
    cgstMinor: sum('cgstMinor'),
    sgstMinor: sum('sgstMinor'),
    igstMinor: sum('igstMinor'),
    taxMinor: sum('taxMinor'),
    totalMinor: sum('totalMinor'),
  };
}

/* -------------------------- Indian formatting/words ------------------------- */

const inr = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** 1234567 paise → "12,345.67" (lakh/crore grouping, no symbol). */
export const formatINRNumber = (minor) => inr.format((Number(minor) || 0) / 100);
/** 3000000 paise → "₹30,000.00". */
export const formatINR = (minor) => `₹${formatINRNumber(minor)}`;

const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
const below100 = (n) => (n < 20 ? ONES[n] : TENS[Math.floor(n / 10)] + (n % 10 ? ` ${ONES[n % 10]}` : ''));
const below1000 = (n) => [n >= 100 ? `${ONES[Math.floor(n / 100)]} Hundred` : '', n % 100 ? below100(n % 100) : ''].filter(Boolean).join(' ');

function wholeWords(n) {
  if (n === 0) return 'Zero';
  const crore = Math.floor(n / 1e7);
  const lakh = Math.floor((n % 1e7) / 1e5);
  const thousand = Math.floor((n % 1e5) / 1e3);
  const rest = n % 1e3;
  return [
    crore ? `${wholeWords(crore)} Crore` : '',
    lakh ? `${below100(lakh)} Lakh` : '',
    thousand ? `${below100(thousand)} Thousand` : '',
    rest ? below1000(rest) : '',
  ]
    .filter(Boolean)
    .join(' ');
}

/** 3000000 → "Rupees Thirty Thousand Only"; 12500050 → "… and Fifty Paise Only". */
export function amountInWords(minor) {
  const total = Math.max(0, Math.round(Number(minor) || 0));
  const rupees = Math.floor(total / 100);
  const paise = total % 100;
  return `Rupees ${wholeWords(rupees)}${paise ? ` and ${below100(paise)} Paise` : ''} Only`;
}

/* ------------------------- Financial year + numbering ------------------------ */

const IST_OFFSET_MS = 5.5 * 3600 * 1000;

/** Indian financial year (April–March, India time) as "26-27". */
export function financialYear(date = new Date()) {
  const ist = new Date(new Date(date).getTime() + IST_OFFSET_MS);
  const startYear = ist.getUTCMonth() >= 3 ? ist.getUTCFullYear() : ist.getUTCFullYear() - 1;
  const yy = (y) => String(y % 100).padStart(2, '0');
  return `${yy(startYear)}-${yy(startYear + 1)}`;
}

/** GST rule 46 allows at most 16 characters: "KLY/26-27/0001". */
export const formatInvoiceNumber = (prefix, fy, seq) => `${prefix}/${fy}/${String(seq).padStart(4, '0')}`;
