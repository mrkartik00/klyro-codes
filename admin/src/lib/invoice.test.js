import { describe, expect, it } from 'vitest';
import { gstinCheckChar } from '@klyro/shared/gst';
import { emptyForm, effectivePos, formFromInvoice, formProblems, formToPayload, formTotals, gstinStatus, sellerFromSettings, todayIST } from './invoice.js';

const gstin = (state, pan) => {
  const f = `${state}${pan}1Z`;
  return f + gstinCheckChar(f);
};
const SELLER = gstin('09', 'ABCDE1234F');
const BUYER = gstin('03', 'AAACN1234Q');

const netsmartzForm = () => ({
  ...emptyForm(),
  buyer: { name: 'Netsmartz Infotech', address: 'Mohali', gstin: BUYER, stateCode: '', email: '', phone: '' },
  items: [
    { description: 'Technical management of existing website', sac: '998314', quantity: '1', rate: '10000', gstRate: 18 },
    { description: 'New website design and development', sac: '998314', quantity: '1', rate: '20000', gstRate: 18 },
  ],
});

describe('invoice form helpers', () => {
  it('computes the Netsmartz totals: IGST on ₹25,423.73, total ₹30,000', () => {
    const t = formTotals(netsmartzForm(), '09');
    expect(t).toMatchObject({ taxType: 'igst', taxableMinor: 2_542_373, igstMinor: 457_627, totalMinor: 3_000_000 });
  });
  it('switches to CGST + SGST when the client is in the seller state', () => {
    const f = { ...netsmartzForm(), buyer: { ...netsmartzForm().buyer, gstin: SELLER } };
    expect(formTotals(f, '09')).toMatchObject({ taxType: 'cgst_sgst', igstMinor: 0 });
  });
  it('takes the place of supply from the GSTIN unless one is chosen', () => {
    expect(effectivePos(netsmartzForm())).toBe('03');
    expect(effectivePos({ ...netsmartzForm(), placeOfSupplyCode: '07' })).toBe('07');
  });
  it('reports GSTIN status while typing', () => {
    expect(gstinStatus('')).toEqual({ status: 'empty' });
    expect(gstinStatus('03AAA').status).toBe('typing');
    expect(gstinStatus(BUYER)).toMatchObject({ status: 'valid', stateCode: '03', stateName: 'Punjab' });
    expect(gstinStatus(BUYER.slice(0, 14) + (BUYER[14] === 'A' ? 'B' : 'A')).status).toBe('invalid');
  });
  it('builds the API payload in paise with the state from the GSTIN', () => {
    const body = formToPayload(netsmartzForm());
    expect(body).toMatchObject({
      buyer: { name: 'Netsmartz Infotech', gstin: BUYER, stateCode: '03' },
      placeOfSupplyCode: '03',
      taxMode: 'inclusive',
      dueDate: null,
    });
    expect(body.items.map((i) => i.unitAmountMinor)).toEqual([1_000_000, 2_000_000]);
  });
  it('preview payload tolerates a half-filled form and drops an unfinished GSTIN', () => {
    const f = { ...emptyForm(), buyer: { ...emptyForm().buyer, gstin: '03AAA' } };
    const body = formToPayload(f, { preview: true });
    expect(body.buyer.gstin).toBe('');
    expect(body.items).toHaveLength(1);
  });
  it('lists what blocks saving', () => {
    expect(formProblems(emptyForm())).toEqual(['Enter the client name', 'Choose the client state / place of supply', 'Add a line item with a description and an amount']);
    expect(formProblems(netsmartzForm())).toEqual([]);
    const bad = { ...netsmartzForm(), buyer: { ...netsmartzForm().buyer, gstin: '03AAACN1234Q1Z0' } };
    expect(formProblems(bad)[0]).toMatch(/GSTIN/);
  });
  it('round-trips a saved invoice back into the form', () => {
    const f = formFromInvoice({
      buyer: { name: 'N', stateCode: '03' },
      placeOfSupply: { stateCode: '03' },
      items: [{ description: 'x', sac: '998314', quantity: 2, unitAmountMinor: 150_050, gstRate: 18 }],
      taxMode: 'exclusive',
      issueDate: '2026-12-02T00:00:00.000Z',
    });
    expect(f).toMatchObject({ placeOfSupplyCode: '03', taxMode: 'exclusive', issueDate: '2026-12-02' });
    expect(f.items[0]).toMatchObject({ quantity: '2', rate: '1500.5' });
  });
  it('reads Klyro business details from settings rows', () => {
    const s = sellerFromSettings([{ key: 'businessProfile', value: { name: 'Klyro', gstin: SELLER, address: 'Lucknow', signatoryName: 'K' } }]);
    expect(s).toMatchObject({ complete: true, stateCode: '09', stateName: 'Uttar Pradesh', defaultSac: '998314', signatoryName: 'K' });
    expect(sellerFromSettings([]).complete).toBe(false);
  });
  it('defaults the invoice date to a valid India date', () => {
    expect(todayIST()).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});
