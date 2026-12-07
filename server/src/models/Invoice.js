import mongoose from 'mongoose';
import { INVOICE_STATUSES } from '@klyro/shared/enums';
import { basePlugin } from './plugins/base.js';

// Party snapshot printed on a GST invoice (copied in, so later edits to
// Settings or a client never change an invoice that was already issued).
const party = {
  name: { type: String, trim: true },
  address: { type: String, trim: true },
  gstin: { type: String, trim: true, uppercase: true },
  pan: { type: String, trim: true, uppercase: true },
  state: { type: String, trim: true },
  stateCode: { type: String, trim: true },
  email: { type: String, trim: true },
  phone: { type: String, trim: true },
  website: { type: String, trim: true },
  tagline: { type: String, trim: true },
};

const lineItem = new mongoose.Schema(
  {
    description: { type: String, required: true, trim: true },
    sac: { type: String, trim: true },
    quantity: { type: Number, default: 1, min: 0 },
    unitAmountMinor: { type: Number, required: true, min: 0 },
    gstRate: { type: Number, default: 18, min: 0, max: 100 },
  },
  { _id: false },
);

const invoiceSchema = new mongoose.Schema({
  dealId: { type: mongoose.Schema.Types.ObjectId, ref: 'Deal', index: true },
  projectId: { type: mongoose.Schema.Types.ObjectId, ref: 'Project', index: true },
  milestoneId: { type: mongoose.Schema.Types.ObjectId, ref: 'Milestone' },
  number: { type: String, required: true },
  status: { type: String, enum: INVOICE_STATUSES, default: 'draft', index: true },
  currency: { type: String, enum: ['USD', 'GBP', 'INR'], default: 'USD' },
  amountMinor: { type: Number, required: true },
  paidMinor: { type: Number, default: 0 },
  dueDate: { type: Date },
  gatewayOrderId: { type: String, default: null },

  // ---- Custom GST invoices (kind === 'custom'); all optional for auto invoices ----
  kind: { type: String, enum: ['auto', 'custom'], default: 'auto', index: true },
  issueDate: { type: Date },
  issuedAt: { type: Date },
  voidedAt: { type: Date },
  voidReason: { type: String, trim: true },
  seller: { type: new mongoose.Schema(party, { _id: false }) },
  buyer: { type: new mongoose.Schema(party, { _id: false }) },
  placeOfSupply: {
    type: new mongoose.Schema({ state: String, stateCode: String }, { _id: false }),
  },
  items: { type: [lineItem], default: undefined },
  taxMode: { type: String, enum: ['inclusive', 'exclusive'] },
  taxType: { type: String, enum: ['igst', 'cgst_sgst', 'none'] },
  totals: {
    type: new mongoose.Schema(
      {
        taxableMinor: Number,
        cgstMinor: Number,
        sgstMinor: Number,
        igstMinor: Number,
        taxMinor: Number,
        totalMinor: Number,
      },
      { _id: false },
    ),
  },
  serviceFrom: { type: Date },
  serviceTo: { type: Date },
  reverseCharge: { type: Boolean, default: false },
  notes: { type: String, trim: true },
  terms: { type: String, trim: true },
  bankDetails: { type: String },
  signatoryName: { type: String, trim: true },
});
invoiceSchema.plugin(basePlugin, { softDelete: true });
invoiceSchema.index({ workspaceId: 1, number: 1 }, { unique: true });

export const Invoice = mongoose.model('Invoice', invoiceSchema);
