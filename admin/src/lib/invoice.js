import { computeInvoiceTotals, validateGstin, normalizeGstin, stateFromGstin, stateByCode, DEFAULT_SAC, DEFAULT_GST_RATE } from '@klyro/shared/gst';
import { toMinor } from './format.js';

export const DEFAULT_TERMS = '1. Payment is due within 7 days of the invoice date unless agreed otherwise.\n2. Work is carried out on a contract basis as agreed with the client.';

/** Today's date in India (YYYY-MM-DD), the default invoice date. */
export const todayIST = () => new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);

export const emptyItem = (sac = DEFAULT_SAC) => ({ description: '', sac, quantity: '1', rate: '', gstRate: DEFAULT_GST_RATE });

export const emptyForm = (defaults = {}) => ({
  buyer: { name: '', address: '', gstin: '', stateCode: '', email: '', phone: '' },
  placeOfSupplyCode: '',
  items: [emptyItem(defaults.sac)],
  taxMode: 'inclusive',
  issueDate: todayIST(),
  dueDate: '',
  serviceFrom: '',
  serviceTo: '',
  reverseCharge: false,
  notes: '',
  terms: DEFAULT_TERMS,
  signatoryName: defaults.signatoryName || '',
});

/** Rebuild the form from a saved invoice (rates come back as rupees). */
export function formFromInvoice(inv) {
  const day = (d) => (d ? new Date(d).toISOString().slice(0, 10) : '');
  return {
    buyer: {
      name: inv.buyer?.name || '',
      address: inv.buyer?.address || '',
      gstin: inv.buyer?.gstin || '',
      stateCode: inv.buyer?.stateCode || '',
      email: inv.buyer?.email || '',
      phone: inv.buyer?.phone || '',
    },
    placeOfSupplyCode: inv.placeOfSupply?.stateCode || '',
    items: (inv.items?.length ? inv.items : [{}]).map((i) => ({
      description: i.description || '',
      sac: i.sac || DEFAULT_SAC,
      quantity: String(i.quantity ?? 1),
      rate: i.unitAmountMinor != null ? String(i.unitAmountMinor / 100) : '',
      gstRate: i.gstRate ?? DEFAULT_GST_RATE,
    })),
    taxMode: inv.taxMode || 'inclusive',
    issueDate: day(inv.issueDate) || todayIST(),
    dueDate: day(inv.dueDate),
    serviceFrom: day(inv.serviceFrom),
    serviceTo: day(inv.serviceTo),
    reverseCharge: Boolean(inv.reverseCharge),
    notes: inv.notes || '',
    terms: inv.terms ?? '',
    signatoryName: inv.signatoryName || '',
  };
}

/** Client GSTIN feedback while typing; a valid one also tells us the state. */
export function gstinStatus(value) {
  const g = normalizeGstin(value);
  if (!g) return { status: 'empty' };
  const r = validateGstin(g);
  if (!r.valid) return { status: g.length < 15 ? 'typing' : 'invalid', message: r.reason };
  return { status: 'valid', stateCode: r.stateCode, stateName: stateFromGstin(g)?.name };
}

/** The state that decides CGST+SGST vs IGST: chosen place of supply, else the client's state. */
export function effectivePos(form) {
  const fromGstin = gstinStatus(form.buyer.gstin);
  return form.placeOfSupplyCode || form.buyer.stateCode || (fromGstin.status === 'valid' ? fromGstin.stateCode : '');
}

const toItem = (i) => ({
  description: i.description.trim(),
  sac: String(i.sac || '').trim() || undefined,
  quantity: Number(i.quantity) > 0 ? Number(i.quantity) : 1,
  unitAmountMinor: toMinor(i.rate),
  gstRate: Number(i.gstRate) || 0,
});

/** Totals exactly as the server will compute them. */
export function formTotals(form, sellerStateCode) {
  return computeInvoiceTotals({
    items: form.items.filter((i) => toMinor(i.rate) > 0).map(toItem),
    taxMode: form.taxMode,
    sellerStateCode,
    posStateCode: effectivePos(form),
  });
}

/**
 * API body. `preview` keeps half-filled rows so the letterhead updates while
 * typing, and drops a GSTIN that is not valid yet.
 */
export function formToPayload(form, { preview = false } = {}) {
  const g = gstinStatus(form.buyer.gstin);
  const items = form.items.filter((i) => (preview ? i.description.trim() || i.rate : i.description.trim() && toMinor(i.rate) > 0)).map(toItem);
  const pos = effectivePos(form);
  const body = {
    buyer: {
      name: form.buyer.name.trim(),
      address: form.buyer.address.trim(),
      gstin: preview && g.status !== 'valid' ? '' : normalizeGstin(form.buyer.gstin),
      stateCode: form.buyer.stateCode || undefined,
      email: form.buyer.email.trim(),
      phone: form.buyer.phone.trim(),
    },
    placeOfSupplyCode: pos || undefined,
    items: items.length ? items : [{ description: '', quantity: 1, unitAmountMinor: 0, gstRate: DEFAULT_GST_RATE }],
    taxMode: form.taxMode,
    issueDate: form.issueDate || undefined,
    dueDate: form.dueDate || null,
    serviceFrom: form.serviceFrom || undefined,
    serviceTo: form.serviceTo || undefined,
    reverseCharge: form.reverseCharge,
    notes: form.notes.trim(),
    terms: form.terms.trim(),
    signatoryName: form.signatoryName.trim() || undefined,
  };
  // A GSTIN decides the state; do not send a conflicting manual one.
  if (g.status === 'valid') body.buyer.stateCode = g.stateCode;
  return body;
}

/** Problems that block saving, in plain words. */
export function formProblems(form) {
  const out = [];
  if (!form.buyer.name.trim()) out.push('Enter the client name');
  const g = gstinStatus(form.buyer.gstin);
  if (g.status === 'invalid' || g.status === 'typing') out.push(g.message || 'Client GSTIN is incomplete');
  if (!effectivePos(form) || !stateByCode(effectivePos(form))) out.push('Choose the client state / place of supply');
  const filled = form.items.filter((i) => i.description.trim() && toMinor(i.rate) > 0);
  if (!filled.length) out.push('Add a line item with a description and an amount');
  return out;
}

/** Profile of Klyro from Settings rows → what the builder needs. */
export function sellerFromSettings(rows) {
  const find = (k) => (Array.isArray(rows) ? rows.find((r) => r.key === k)?.value : rows?.[k]);
  const p = find('businessProfile');
  const prof = p && typeof p === 'object' ? p : {};
  const gstin = normalizeGstin(prof.gstin || prof.taxId);
  const stateCode = prof.stateCode || stateFromGstin(gstin)?.code || '';
  return {
    name: prof.legalName || prof.name || 'Klyro',
    gstin,
    gstinOk: validateGstin(gstin).valid,
    stateCode,
    stateName: stateByCode(stateCode)?.name || '',
    address: prof.address || '',
    defaultSac: prof.defaultSac || DEFAULT_SAC,
    signatoryName: prof.signatoryName || '',
    complete: validateGstin(gstin).valid && Boolean(stateCode) && Boolean(prof.address),
  };
}
