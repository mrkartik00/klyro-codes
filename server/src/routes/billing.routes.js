import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../utils/asyncHandler.js';
import { ok, created } from '../utils/apiResponse.js';
import { validateBody } from '../middleware/validate.js';
import { listScoped } from '../utils/query.js';
import { Invoice } from '../models/Invoice.js';
import { Payment } from '../models/Payment.js';
import { Project, Milestone } from '../models/Project.js';
import { sendInvoice, markInvoicePaid } from '../services/billing.service.js';
import { approveMilestone } from '../services/delivery.service.js';
import { createAgreement, signAgreement } from '../services/agreement.service.js';
import { ApiError } from '../utils/ApiError.js';
import { createInvoice, updateDraft, issueInvoice, voidInvoice, deleteDraft, getInvoice, buildInvoiceDraft } from '../services/invoice.service.js';
import { renderGstInvoicePdf } from '../services/gstInvoicePdf.service.js';

export const billingRouter = Router();

/* ---- Invoices ---- */
billingRouter.get(
  '/invoices',
  asyncHandler(async (req, res) => {
    const filter = {};
    if (req.query.status) filter.status = String(req.query.status);
    if (req.query.kind === 'custom' || req.query.kind === 'auto') filter.kind = req.query.kind;
    const result = await listScoped(Invoice, { workspaceId: req.workspaceId, query: req.query, filter, sort: { createdAt: -1 } });
    return ok(res, result.items, result.meta);
  }),
);
/* ---- Custom GST invoices ---- */
const gstItem = z.object({
  description: z.string().trim().min(1, 'Describe the work').max(500),
  sac: z.string().trim().max(10).optional(),
  quantity: z.number().positive().max(100000).default(1),
  unitAmountMinor: z.number().int().min(0).max(100_000_000_000),
  gstRate: z.number().min(0).max(28).default(18),
});
const optText = (max) => z.string().trim().max(max).optional();
const invoiceBody = z.object({
  buyer: z.object({
    name: z.string().trim().min(1, 'Client name is required').max(200),
    address: optText(500),
    gstin: optText(20),
    stateCode: optText(2),
    email: z.union([z.email(), z.literal('')]).optional(),
    phone: optText(30),
  }),
  placeOfSupplyCode: optText(2),
  items: z.array(gstItem).min(1, 'Add at least one line item').max(100),
  taxMode: z.enum(['inclusive', 'exclusive']).default('exclusive'),
  issueDate: z.coerce.date().optional(),
  dueDate: z.coerce.date().nullish(),
  reverseCharge: z.boolean().default(false),
  notes: optText(2000),
  terms: optText(4000),
  signatoryName: optText(100),
});
// Live preview accepts half-filled forms.
const previewBody = invoiceBody.extend({
  buyer: invoiceBody.shape.buyer.extend({ name: z.string().trim().max(200).default('') }),
  items: z.array(gstItem.extend({ description: z.string().trim().max(500).default('') })).min(1).max(100),
});

billingRouter.post(
  '/invoices/preview',
  validateBody(previewBody),
  asyncHandler(async (req, res) => {
    const fields = await buildInvoiceDraft({ workspaceId: req.workspaceId, body: req.body, lenient: true });
    const { buffer } = await renderGstInvoicePdf({ ...fields, number: 'PREVIEW', status: 'draft', issueDate: fields.issueDate ?? new Date() });
    res.type('application/pdf').set('Cache-Control', 'no-store').send(buffer);
  }),
);
billingRouter.post(
  '/invoices',
  validateBody(invoiceBody),
  asyncHandler(async (req, res) => created(res, await createInvoice({ workspaceId: req.workspaceId, actorId: req.auth.userId, body: req.body }))),
);
billingRouter.get(
  '/invoices/:id',
  asyncHandler(async (req, res) => ok(res, await getInvoice({ workspaceId: req.workspaceId, invoiceId: req.params.id }))),
);
billingRouter.patch(
  '/invoices/:id',
  validateBody(invoiceBody),
  asyncHandler(async (req, res) =>
    ok(res, await updateDraft({ workspaceId: req.workspaceId, actorId: req.auth.userId, invoiceId: req.params.id, body: req.body })),
  ),
);
billingRouter.delete(
  '/invoices/:id',
  asyncHandler(async (req, res) => ok(res, await deleteDraft({ workspaceId: req.workspaceId, actorId: req.auth.userId, invoiceId: req.params.id }))),
);
billingRouter.post(
  '/invoices/:id/issue',
  asyncHandler(async (req, res) => ok(res, await issueInvoice({ workspaceId: req.workspaceId, actorId: req.auth.userId, invoiceId: req.params.id }))),
);
billingRouter.post(
  '/invoices/:id/void',
  validateBody(z.object({ reason: z.string().trim().max(300).optional() })),
  asyncHandler(async (req, res) =>
    ok(res, await voidInvoice({ workspaceId: req.workspaceId, actorId: req.auth.userId, invoiceId: req.params.id, reason: req.body.reason })),
  ),
);
billingRouter.get(
  '/invoices/:id/pdf',
  asyncHandler(async (req, res) => {
    const inv = await getInvoice({ workspaceId: req.workspaceId, invoiceId: req.params.id });
    if (inv.kind !== 'custom') throw ApiError.badRequest('PDF is available for custom GST invoices only');
    const sealMode = req.query.mode === 'stamp' ? 'stamp' : 'verified';
    const { buffer } = await renderGstInvoicePdf(inv, { sealMode });
    const name = `${inv.number.replace(/[^A-Za-z0-9-]+/g, '-')}-${sealMode}.pdf`;
    res
      .type('application/pdf')
      .set('Content-Disposition', `${req.query.download ? 'attachment' : 'inline'}; filename="${name}"`)
      .set('Cache-Control', 'no-store')
      .send(buffer);
  }),
);
billingRouter.post(
  '/invoices/:id/send',
  asyncHandler(async (req, res) =>
    ok(res, await sendInvoice({ workspaceId: req.workspaceId, invoiceId: req.params.id, actorId: req.auth.userId })),
  ),
);
billingRouter.post(
  '/invoices/:id/mark-paid',
  validateBody(z.object({ amountMinor: z.number().int().positive().optional(), proofUrl: z.string().optional() })),
  asyncHandler(async (req, res) =>
    ok(res, await markInvoicePaid({ workspaceId: req.workspaceId, invoiceId: req.params.id, ...req.body, actorId: req.auth.userId })),
  ),
);

/* ---- Payments ---- */
billingRouter.get(
  '/payments',
  asyncHandler(async (req, res) => {
    const result = await listScoped(Payment, { workspaceId: req.workspaceId, query: req.query, sort: { createdAt: -1 } });
    return ok(res, result.items, result.meta);
  }),
);

/* ---- Projects & milestones (delivery) ---- */
billingRouter.get(
  '/projects',
  asyncHandler(async (req, res) => {
    const result = await listScoped(Project, { workspaceId: req.workspaceId, query: req.query, sort: { updatedAt: -1 } });
    return ok(res, result.items, result.meta);
  }),
);
billingRouter.get(
  '/projects/:id',
  asyncHandler(async (req, res) => {
    const project = await Project.findOne({ workspaceId: req.workspaceId, _id: req.params.id });
    if (!project) throw ApiError.notFound('Project not found');
    const milestones = await Milestone.find({ workspaceId: req.workspaceId, projectId: project._id }).sort({ order: 1 }).lean();
    return ok(res, { project, milestones });
  }),
);
billingRouter.post(
  '/milestones/:id/approve',
  asyncHandler(async (req, res) =>
    ok(res, await approveMilestone({ workspaceId: req.workspaceId, milestoneId: req.params.id, actorId: req.auth.userId })),
  ),
);

/* ---- Agreements (e-sign) ---- */
billingRouter.post(
  '/agreements',
  validateBody(z.object({ projectId: z.string(), dealId: z.string().optional() })),
  asyncHandler(async (req, res) =>
    created(res, await createAgreement({ workspaceId: req.workspaceId, ...req.body, actorId: req.auth.userId })),
  ),
);
billingRouter.post(
  '/agreements/:id/sign',
  validateBody(z.object({ signedBy: z.string().min(1) })),
  asyncHandler(async (req, res) =>
    ok(
      res,
      await signAgreement({
        workspaceId: req.workspaceId,
        agreementId: req.params.id,
        signedBy: req.body.signedBy,
        ip: req.ip,
        userAgent: req.get('user-agent'),
        actorId: req.auth.userId,
      }),
    ),
  ),
);

export { created };
