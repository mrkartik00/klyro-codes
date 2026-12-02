import mongoose from 'mongoose';

// One running sequence per workspace and financial year ("26-27"), so GST
// invoice numbers are consecutive and restart every 1 April.
const invoiceCounterSchema = new mongoose.Schema(
  {
    workspaceId: { type: mongoose.Schema.Types.ObjectId, ref: 'Workspace', required: true },
    fy: { type: String, required: true },
    seq: { type: Number, default: 0 },
  },
  { timestamps: true },
);
invoiceCounterSchema.index({ workspaceId: 1, fy: 1 }, { unique: true });

export const InvoiceCounter = mongoose.model('InvoiceCounter', invoiceCounterSchema);

/**
 * Atomically take the next sequence number. Pass the active session so the
 * increment rolls back together with the invoice write if that fails (no gaps).
 */
export async function nextInvoiceSeq(workspaceId, fy, session) {
  const doc = await InvoiceCounter.findOneAndUpdate(
    { workspaceId, fy },
    { $inc: { seq: 1 } },
    { upsert: true, returnDocument: 'after', session, setDefaultsOnInsert: true },
  );
  return doc.seq;
}
