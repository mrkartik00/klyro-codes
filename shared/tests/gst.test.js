import { describe, expect, it } from 'vitest';
import {
  amountInWords,
  computeInvoiceTotals,
  financialYear,
  formatINR,
  formatINRNumber,
  formatInvoiceNumber,
  gstinCheckChar,
  stateByCode,
  stateFromGstin,
  validateGstin,
  validatePan,
} from '../src/gst.js';

// Build a structurally valid GSTIN (right checksum) for a state + PAN.
const makeGstin = (stateCode, pan, entity = '1') => {
  const first14 = `${stateCode}${pan}${entity}Z`;
  return first14 + gstinCheckChar(first14);
};

describe('GSTIN / PAN validation', () => {
  it('accepts a well-formed GSTIN and reads its state', () => {
    const g = makeGstin('09', 'ABCDE1234F');
    expect(validateGstin(g)).toEqual({ valid: true, stateCode: '09' });
    expect(stateFromGstin(g).name).toBe('Uttar Pradesh');
  });
  it('accepts lowercase / padded input', () => {
    expect(validateGstin(` ${makeGstin('03', 'AAAPL1234C').toLowerCase()} `).valid).toBe(true);
  });
  it('rejects wrong length, shape, state and checksum', () => {
    expect(validateGstin('09ABCDE1234F1Z').valid).toBe(false);
    expect(validateGstin('XXABCDE1234F1Z5').valid).toBe(false);
    expect(validateGstin(makeGstin('09', 'ABCDE1234F').replace(/^09/, '00')).valid).toBe(false);
    const g = makeGstin('09', 'ABCDE1234F');
    const badCheck = g.slice(0, 14) + (g[14] === 'A' ? 'B' : 'A');
    expect(validateGstin(badCheck)).toMatchObject({ valid: false, reason: expect.stringMatching(/check digit/) });
  });
  it('validates PAN shape', () => {
    expect(validatePan('abcde1234f')).toBe(true);
    expect(validatePan('ABCDE12345')).toBe(false);
  });
});

describe('computeInvoiceTotals', () => {
  it('Netsmartz case: ₹30,000 inclusive of 18% GST, UP → Punjab is IGST', () => {
    const t = computeInvoiceTotals({
      items: [{ quantity: 1, unitAmountMinor: 3_000_000, gstRate: 18 }],
      taxMode: 'inclusive',
      sellerStateCode: '09',
      posStateCode: '03',
    });
    expect(t.taxType).toBe('igst');
    expect(t.taxableMinor).toBe(2_542_373);
    expect(t.igstMinor).toBe(457_627);
    expect(t.cgstMinor + t.sgstMinor).toBe(0);
    expect(t.totalMinor).toBe(3_000_000);
  });
  it('same state splits tax into CGST + SGST', () => {
    const t = computeInvoiceTotals({
      items: [{ quantity: 1, unitAmountMinor: 100_000, gstRate: 18 }],
      taxMode: 'exclusive',
      sellerStateCode: '09',
      posStateCode: '09',
    });
    expect(t).toMatchObject({ taxType: 'cgst_sgst', cgstMinor: 9_000, sgstMinor: 9_000, igstMinor: 0, totalMinor: 118_000 });
  });
  it('an odd paisa of tax goes to SGST so CGST + SGST equals the tax', () => {
    const t = computeInvoiceTotals({ items: [{ unitAmountMinor: 3_000_000, gstRate: 18 }], taxMode: 'inclusive', sellerStateCode: '09', posStateCode: '09' });
    expect(t.cgstMinor + t.sgstMinor).toBe(457_627);
    expect(t.sgstMinor - t.cgstMinor).toBe(1);
  });
  it('exclusive mode adds GST on top', () => {
    const t = computeInvoiceTotals({ items: [{ unitAmountMinor: 2_542_373, gstRate: 18 }], taxMode: 'exclusive', sellerStateCode: '09', posStateCode: '03' });
    expect(t.igstMinor).toBe(457_627);
    expect(t.totalMinor).toBe(3_000_000);
  });
  it('handles quantity and several lines, inclusive total stays exact', () => {
    const t = computeInvoiceTotals({
      items: [
        { quantity: 2, unitAmountMinor: 500_000, gstRate: 18 },
        { quantity: 1, unitAmountMinor: 2_000_000, gstRate: 18 },
      ],
      taxMode: 'inclusive',
      sellerStateCode: '09',
      posStateCode: '03',
    });
    expect(t.totalMinor).toBe(3_000_000);
    expect(t.lines).toHaveLength(2);
    expect(t.taxableMinor + t.igstMinor).toBe(t.totalMinor);
  });
  it('0% GST and unknown states', () => {
    const zero = computeInvoiceTotals({ items: [{ unitAmountMinor: 10_000, gstRate: 0 }], sellerStateCode: '09', posStateCode: '03' });
    expect(zero).toMatchObject({ taxType: 'none', taxMinor: 0, totalMinor: 10_000 });
    const unknown = computeInvoiceTotals({ items: [{ unitAmountMinor: 10_000, gstRate: 18 }] });
    expect(unknown.taxType).toBe('igst');
  });
});

describe('Indian formatting', () => {
  it('groups with lakh / crore separators', () => {
    expect(formatINRNumber(10_000_000)).toBe('1,00,000.00');
    expect(formatINR(3_000_000)).toBe('₹30,000.00');
    expect(formatINR(1_00_00_000_00)).toBe('₹1,00,00,000.00');
  });
  it('writes amounts in Indian words', () => {
    expect(amountInWords(3_000_000)).toBe('Rupees Thirty Thousand Only');
    expect(amountInWords(12_500_050)).toBe('Rupees One Lakh Twenty Five Thousand and Fifty Paise Only');
    expect(amountInWords(1_00_00_000_00)).toBe('Rupees One Crore Only');
    expect(amountInWords(10_100)).toBe('Rupees One Hundred One Only');
    expect(amountInWords(5)).toBe('Rupees Zero and Five Paise Only');
  });
});

describe('financial year + invoice numbers', () => {
  it('rolls over on 1 April India time', () => {
    expect(financialYear(new Date('2026-03-31T10:00:00+05:30'))).toBe('25-26');
    expect(financialYear(new Date('2026-04-01T00:30:00+05:30'))).toBe('26-27');
    expect(financialYear(new Date('2026-03-31T19:00:00Z'))).toBe('26-27'); // already 1 April in IST
    expect(financialYear(new Date('2026-12-02T10:00:00Z'))).toBe('26-27');
  });
  it('formats within the 16 character GST limit', () => {
    const n = formatInvoiceNumber('KLY', '26-27', 1);
    expect(n).toBe('KLY/26-27/0001');
    expect(formatInvoiceNumber('KLY', '26-27', 123456).length).toBeLessThanOrEqual(16);
  });
  it('knows state codes', () => {
    expect(stateByCode('03').name).toBe('Punjab');
    expect(stateByCode('99').name).toBe('Centre Jurisdiction');
    expect(stateByCode('00')).toBeNull();
  });
});
