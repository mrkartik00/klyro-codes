import mongoose from 'mongoose';
import {
  computeInvoiceTotals,
  financialYear,
  formatInvoiceNumber,
  normalizeGstin,
  normalizePan,
  stateByCode,
  stateFromGstin,
  validateGstin,
  validatePan,
  DEFAULT_SAC,
} from '@klyro/shared/gst';
import { Invoice } from '../models/Invoice.js';
import { nextInvoiceSeq } from '../models/InvoiceCounter.js';
import { Setting } from '../models/Setting.js';
import { withTransaction } from '../utils/transaction.js';
import { assertTransition } from '../utils/stateMachine.js';
import { ApiError } from '../utils/ApiError.js';
import { writeAudit } from './audit.service.js';

export const INVOICE_PREFIX = 'KLY';

const bad = (message, path) => ApiError.badRequest(message, { code: 'VALIDATION', details: [{ path, message }] });
const clean = (v) => (typeof v === 'string' ? v.trim() : v);

/** Klyro's own details as configured in Settings → Business profile / Payment details. */
export async function loadBusiness(workspaceId) {
  const rows = await Setting.find({ workspaceId, key: { $in: ['businessProfile', 'bankDetails'] } }).lean();
  const map = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  const p = map.businessProfile && typeof map.businessProfile === 'object' ? map.businessProfile : {};
  const gstin = normalizeGstin(p.gstin || p.taxId);
  const code = p.stateCode || stateFromGstin(gstin)?.code || '';
  const seller = {
    name: clean(p.legalName) || clean(p.name) || 'Klyro',
    address: clean(p.address) || '',
    gstin,
    pan: normalizePan(p.pan),
    state: stateByCode(code)?.name || '',
    stateCode: code,
    email: clean(p.email) || '',
    phone: clean(p.phone) || '',
    website: clean(p.website) || '',
    tagline: clean(p.tagline) || '',
  };
  return { seller, bankDetails: typeof map.bankDetails === 'string' ? map.bankDetails : '', signatoryName: clean(p.signatoryName) || '', defaultSac: clean(p.defaultSac) || DEFAULT_SAC };
}

/** Everything that must exist on the seller side before an invoice can be issued. */
export function sellerProblems(seller) {
  const out = [];
  if (!seller.name) out.push('business name');
  if (!seller.address) out.push('address');
  if (!validateGstin(seller.gstin).valid) out.push('a valid GSTIN');
  if (!seller.stateCode || !stateByCode(seller.stateCode)) out.push('state');
  if (seller.pan && !validatePan(seller.pan)) out.push('a valid PAN');
  return out;
}

/** Turn the request body into the invoice fields (without totals or numbering). */
function buildFields(body, business, { lenient = false } = {}) {
  const buyerGstin = normalizeGstin(body.buyer.gstin);
  if (buyerGstin) {
    const g = validateGstin(buyerGstin);
    if (!g.valid) throw bad(`Client ${g.reason}`, 'buyer.gstin');
  }
  const gstState = buyerGstin ? stateFromGstin(buyerGstin) : null;
  const buyerCode = body.buyer.stateCode || gstState?.code || '';
  if (buyerCode && !stateByCode(buyerCode)) throw bad('Unknown client state', 'buyer.stateCode');
  if (gstState && buyerCode && gstState.code !== buyerCode) throw bad('Client GSTIN does not match the selected state', 'buyer.stateCode');

  // A live preview may be requested before the place of supply is chosen: fall back to the seller's state.
  const posCode = body.placeOfSupplyCode || buyerCode || (lenient ? business.seller.stateCode : '');
  if (!lenient && (!posCode || !stateByCode(posCode))) throw bad('Choose the place of supply', 'placeOfSupplyCode');

  return {
    kind: 'custom',
    currency: 'INR',
    seller: business.seller,
    buyer: {
      name: clean(body.buyer.name),
      address: clean(body.buyer.address) || '',
      gstin: buyerGstin,
      state: stateByCode(buyerCode)?.name || '',
      stateCode: buyerCode,
      email: clean(body.buyer.email) || '',
      phone: clean(body.buyer.phone) || '',
    },
    placeOfSupply: { state: stateByCode(posCode)?.name || '', stateCode: posCode || '' },
    items: body.items.map((i) => ({
      description: clean(i.description),
      sac: clean(i.sac) || business.defaultSac,
      quantity: i.quantity,
      unitAmountMinor: i.unitAmountMinor,
      gstRate: i.gstRate,
    })),
    taxMode: body.taxMode,
    issueDate: body.issueDate ?? undefined,
    dueDate: body.dueDate ?? undefined,
    serviceFrom: body.serviceFrom ?? undefined,
    serviceTo: body.serviceTo ?? undefined,
    reverseCharge: Boolean(body.reverseCharge),
    notes: clean(body.notes) || '',
    terms: clean(body.terms) || '',
    signatoryName: body.signatoryName !== undefined ? clean(body.signatoryName) : business.signatoryName,
    bankDetails: business.bankDetails,
  };
}

/** Totals are always recomputed on the server; whatever the client sent is ignored. */
function applyTotals(fields) {
  const t = computeInvoiceTotals({
    items: fields.items,
    taxMode: fields.taxMode,
    sellerStateCode: fields.seller.stateCode,
    posStateCode: fields.placeOfSupply.stateCode,
  });
  fields.taxType = t.taxType;
  fields.totals = {
    taxableMinor: t.taxableMinor,
    cgstMinor: t.cgstMinor,
    sgstMinor: t.sgstMinor,
    igstMinor: t.igstMinor,
    taxMinor: t.taxMinor,
    totalMinor: t.totalMinor,
  };
  fields.amountMinor = t.totalMinor;
  return fields;
}

/** Build (but do not save) the invoice fields — used for live preview. */
export async function buildInvoiceDraft({ workspaceId, body, lenient = false }) {
  const business = await loadBusiness(workspaceId);
  return applyTotals(buildFields(body, business, { lenient }));
}

async function findCustom(workspaceId, id, session) {
  if (!mongoose.isValidObjectId(id)) throw ApiError.notFound('Invoice not found');
  const inv = await Invoice.findOne({ workspaceId, _id: id, deletedAt: null }).session(session ?? null);
  if (!inv) throw ApiError.notFound('Invoice not found');
  if (inv.kind !== 'custom') throw ApiError.conflict('Only custom invoices can be changed here');
  return inv;
}

export async function createInvoice({ workspaceId, actorId, body }) {
  const fields = await buildInvoiceDraft({ workspaceId, body });
  const _id = new mongoose.Types.ObjectId();
  return withTransaction(async (session) => {
    const [inv] = await Invoice.create(
      [{ _id, workspaceId, createdBy: actorId, ...fields, number: `DRAFT-${String(_id).slice(-8).toUpperCase()}`, status: 'draft' }],
      { session, ordered: true },
    );
    await writeAudit({ workspaceId, actorId, action: 'invoice.create', entity: 'invoice', entityId: inv._id, meta: { totalMinor: fields.amountMinor } }, session);
    return inv;
  });
}

export async function updateDraft({ workspaceId, actorId, invoiceId, body }) {
  const fields = await buildInvoiceDraft({ workspaceId, body });
  return withTransaction(async (session) => {
    const inv = await findCustom(workspaceId, invoiceId, session);
    if (inv.status !== 'draft') throw ApiError.conflict('Issued invoices are locked. Void it and create a new one to change it.');
    inv.set(fields);
    await inv.save({ session });
    await writeAudit({ workspaceId, actorId, action: 'invoice.update', entity: 'invoice', entityId: inv._id, meta: { totalMinor: fields.amountMinor } }, session);
    return inv;
  });
}

/** Assign the next GST number for the financial year and lock the invoice (draft → sent). */
export async function issueInvoice({ workspaceId, actorId, invoiceId }) {
  await findCustom(workspaceId, invoiceId); // 404 before anything else for unknown / foreign ids
  const business = await loadBusiness(workspaceId);
  const missing = sellerProblems(business.seller);
  if (missing.length) {
    throw ApiError.conflict(`Complete your business profile in Settings first: ${missing.join(', ')}`, { code: 'SELLER_INCOMPLETE', details: { missing } });
  }
  return withTransaction(async (session) => {
    const inv = await findCustom(workspaceId, invoiceId, session);
    assertTransition('invoice', inv.status, 'sent');
    if (!inv.items?.length || !(inv.amountMinor > 0)) throw ApiError.conflict('Add at least one line item with an amount before issuing');
    if (!inv.buyer?.name) throw ApiError.conflict('Add the client name before issuing');

    const issueDate = inv.issueDate ?? new Date();
    const fy = financialYear(issueDate);
    const seq = await nextInvoiceSeq(workspaceId, fy, session);
    // Refresh the seller snapshot so the issued invoice carries the profile as of today.
    const plain = inv.toObject();
    const f = applyTotals({ items: plain.items, taxMode: plain.taxMode, seller: business.seller, placeOfSupply: plain.placeOfSupply });
    inv.set({ seller: f.seller, bankDetails: business.bankDetails, taxType: f.taxType, totals: f.totals, amountMinor: f.amountMinor });
    inv.number = formatInvoiceNumber(INVOICE_PREFIX, fy, seq);
    inv.issueDate = issueDate;
    inv.issuedAt = new Date();
    inv.status = 'sent';
    await inv.save({ session });
    await writeAudit({ workspaceId, actorId, action: 'invoice.issued', entity: 'invoice', entityId: inv._id, meta: { number: inv.number, totalMinor: inv.amountMinor } }, session);
    return inv;
  });
}

export async function voidInvoice({ workspaceId, actorId, invoiceId, reason }) {
  return withTransaction(async (session) => {
    const inv = await findCustom(workspaceId, invoiceId, session);
    if (inv.paidMinor > 0) throw ApiError.conflict('This invoice has payments recorded and cannot be voided');
    assertTransition('invoice', inv.status, 'void');
    inv.status = 'void';
    inv.voidedAt = new Date();
    inv.voidReason = clean(reason) || undefined;
    await inv.save({ session });
    await writeAudit({ workspaceId, actorId, action: 'invoice.void', entity: 'invoice', entityId: inv._id, meta: { number: inv.number, reason } }, session);
    return inv;
  });
}

/** Drafts never consumed a number, so deleting one leaves no gap in the sequence. */
export async function deleteDraft({ workspaceId, actorId, invoiceId }) {
  return withTransaction(async (session) => {
    const inv = await findCustom(workspaceId, invoiceId, session);
    if (inv.status !== 'draft') throw ApiError.conflict('Only drafts can be deleted. Void an issued invoice instead.');
    inv.deletedAt = new Date();
    await inv.save({ session });
    await writeAudit({ workspaceId, actorId, action: 'invoice.delete', entity: 'invoice', entityId: inv._id }, session);
    return { deleted: true };
  });
}

export async function getInvoice({ workspaceId, invoiceId }) {
  if (!mongoose.isValidObjectId(invoiceId)) throw ApiError.notFound('Invoice not found');
  const inv = await Invoice.findOne({ workspaceId, _id: invoiceId, deletedAt: null });
  if (!inv) throw ApiError.notFound('Invoice not found');
  return inv;
}
