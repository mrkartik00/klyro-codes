import { describe, expect, it, beforeAll, beforeEach, vi } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';

// No real storage / email / gateway in tests.
vi.mock('../../src/config/spaces.js', () => ({ getSpaces: () => null, bucket: 'test', keyFor: (p) => `klyro/${p}` }));
vi.mock('../../src/integrations/brevo/index.js', () => ({ sendTransactional: vi.fn(async () => ({ ok: true })) }));
vi.mock('../../src/integrations/razorpay/index.js', () => ({
  createOrder: vi.fn(async () => ({ id: 'order_test', stub: false })),
  verifyWebhook: vi.fn(() => true),
}));

const { env } = await import('../../src/config/env.js');
const { createApp } = await import('../../src/app.js');
const { Workspace } = await import('../../src/models/Workspace.js');
const { User } = await import('../../src/models/User.js');
const { Setting } = await import('../../src/models/Setting.js');
const { Invoice } = await import('../../src/models/Invoice.js');
const { InvoiceCounter } = await import('../../src/models/InvoiceCounter.js');
const { AuditLog } = await import('../../src/models/AuditLog.js');
const { sendInvoice, markInvoicePaid } = await import('../../src/services/billing.service.js');
const { renderGstInvoicePdf } = await import('../../src/services/gstInvoicePdf.service.js');
const { sendTransactional } = await import('../../src/integrations/brevo/index.js');
const { gstinCheckChar, financialYear } = await import('@klyro/shared/gst');

// supertest parser that keeps the raw PDF bytes.
const binary = (res, cb) => {
  const chunks = [];
  res.on('data', (c) => chunks.push(c));
  res.on('end', () => cb(null, Buffer.concat(chunks)));
};

const makeGstin = (state, pan) => {
  const first14 = `${state}${pan}1Z`;
  return first14 + gstinCheckChar(first14);
};
const SELLER_GSTIN = makeGstin('09', 'ABCDE1234F');
const BUYER_GSTIN = makeGstin('03', 'AAACN1234Q');

// The Netsmartz contract: ₹30,000 including 18% GST, split over two lines.
const netsmartz = (over = {}) => ({
  buyer: { name: 'Netsmartz Infotech', address: 'Mohali, Punjab', gstin: BUYER_GSTIN, email: 'accounts@netsmartz.example' },
  items: [
    { description: 'Technical management & maintenance of existing website (contract)', sac: '998314', quantity: 1, unitAmountMinor: 1_000_000, gstRate: 18 },
    { description: 'Design & development of new website (contract)', sac: '998314', quantity: 1, unitAmountMinor: 2_000_000, gstRate: 18 },
  ],
  taxMode: 'inclusive',
  ...over,
});

describe('custom GST invoices', () => {
  let app, ws, otherWs, token, otherToken;
  const api = (method, url, t = token) => request(app)[method](`/api/v1/admin/billing${url}`).set('Authorization', `Bearer ${t}`);
  const tokenFor = (user, workspace) =>
    jwt.sign({ sub: String(user._id), workspaceId: String(workspace._id), role: 'admin', twoFactorEnabled: true }, env.JWT_ACCESS_SECRET, { expiresIn: '15m' });
  const setProfile = (workspaceId, value) =>
    Setting.findOneAndUpdate({ workspaceId, key: 'businessProfile' }, { $set: { value } }, { upsert: true });
  const profile = { name: 'Klyro', address: 'Lucknow, Uttar Pradesh', gstin: SELLER_GSTIN, pan: 'ABCDE1234F', email: 'billing@klyro.codes', signatoryName: 'Kartik' };

  beforeAll(async () => {
    app = createApp();
    ws = await Workspace.create({ name: 'Klyro', slug: 'klyro-gst' });
    otherWs = await Workspace.create({ name: 'Other', slug: 'other-gst' });
    const admin = await User.create({ name: 'Admin', email: 'gst-admin@klyro.codes', passwordHash: 'x', role: 'admin' });
    const other = await User.create({ name: 'Other', email: 'gst-other@klyro.codes', passwordHash: 'x', role: 'admin' });
    token = tokenFor(admin, ws);
    otherToken = tokenFor(other, otherWs);
  });
  beforeEach(async () => {
    vi.mocked(sendTransactional).mockClear();
    await Promise.all([Invoice.deleteMany({}), InvoiceCounter.deleteMany({}), Setting.deleteMany({}), AuditLog.deleteMany({})]);
    await setProfile(ws._id, profile);
    await Setting.create({ workspaceId: ws._id, key: 'bankDetails', value: 'Bank: Test Bank\nA/c: 12345\nIFSC: TEST0000001' });
  });

  it('creates the Netsmartz draft: IGST ₹4,576.27 on ₹25,423.73, total ₹30,000, ignoring client totals', async () => {
    const res = await api('post', '/invoices').send({ ...netsmartz(), totals: { totalMinor: 1 }, amountMinor: 1 });
    expect(res.status).toBe(201);
    const inv = res.body.data;
    expect(inv).toMatchObject({ kind: 'custom', status: 'draft', currency: 'INR', amountMinor: 3_000_000, taxType: 'igst' });
    expect(inv.number).toMatch(/^DRAFT-[0-9A-F]{8}$/);
    expect(inv.totals).toMatchObject({ taxableMinor: 2_542_373, igstMinor: 457_627, cgstMinor: 0, sgstMinor: 0, totalMinor: 3_000_000 });
    expect(inv.buyer).toMatchObject({ state: 'Punjab', stateCode: '03' }); // read from the GSTIN
    expect(inv.placeOfSupply).toMatchObject({ state: 'Punjab', stateCode: '03' });
    expect(inv.seller).toMatchObject({ name: 'Klyro', gstin: SELLER_GSTIN, state: 'Uttar Pradesh', stateCode: '09' });
    expect(inv.bankDetails).toContain('IFSC: TEST0000001');
  });

  it('uses CGST + SGST when supplier and place of supply are in the same state', async () => {
    const res = await api('post', '/invoices').send(netsmartz({ buyer: { name: 'Local Co', stateCode: '09' }, taxMode: 'exclusive' }));
    expect(res.status).toBe(201);
    expect(res.body.data.taxType).toBe('cgst_sgst');
    expect(res.body.data.totals).toMatchObject({ taxableMinor: 3_000_000, cgstMinor: 270_000, sgstMinor: 270_000, igstMinor: 0, totalMinor: 3_540_000 });
  });

  it('validates input', async () => {
    const badGstin = await api('post', '/invoices').send(netsmartz({ buyer: { name: 'X', gstin: '03AAACN1234Q1Z0' } }));
    expect(badGstin.status).toBe(400);
    expect(JSON.stringify(badGstin.body)).toMatch(/GSTIN/);
    expect((await api('post', '/invoices').send(netsmartz({ items: [] }))).status).toBe(400);
    expect((await api('post', '/invoices').send(netsmartz({ buyer: { name: '' } }))).status).toBe(400);
    expect((await api('post', '/invoices').send(netsmartz({ buyer: { name: 'No state' } }))).status).toBe(400); // no place of supply
    expect((await api('post', '/invoices').send(netsmartz({ buyer: { name: 'Mismatch', gstin: BUYER_GSTIN, stateCode: '09' } }))).status).toBe(400);
  });

  it('edits a draft, then issues it with the next FY number and locks it', async () => {
    const { body } = await api('post', '/invoices').send(netsmartz());
    const id = body.data._id ?? body.data.id;
    const edit = await api('patch', `/invoices/${id}`).send(netsmartz({ notes: 'Contract work for FY' }));
    expect(edit.status).toBe(200);
    expect(edit.body.data.notes).toBe('Contract work for FY');

    const issued = await api('post', `/invoices/${id}/issue`);
    expect(issued.status).toBe(200);
    const fy = financialYear(new Date());
    expect(issued.body.data).toMatchObject({ number: `KLY/${fy}/0001`, status: 'sent' });
    expect(issued.body.data.number.length).toBeLessThanOrEqual(16);

    expect((await api('patch', `/invoices/${id}`).send(netsmartz())).status).toBe(409);
    expect((await api('delete', `/invoices/${id}`)).status).toBe(409);
    expect((await api('post', `/invoices/${id}/issue`)).status).toBe(409); // already issued
    const actions = (await AuditLog.find({ entityId: id }).lean()).map((a) => a.action).sort();
    expect(actions).toEqual(['invoice.create', 'invoice.issued', 'invoice.update']);
  });

  it('refuses to issue until the business profile has a valid GSTIN, address and state', async () => {
    const { body } = await api('post', '/invoices').send(netsmartz());
    await setProfile(ws._id, { name: 'Klyro' });
    const res = await api('post', `/invoices/${body.data._id}/issue`);
    expect(res.status).toBe(409);
    expect(res.body.error.message).toMatch(/GSTIN/);
    expect((await Invoice.findById(body.data._id)).status).toBe('draft');
    expect(await InvoiceCounter.countDocuments({})).toBe(0);
  });

  it('numbers invoices consecutively with no duplicates under parallel issuing', async () => {
    const ids = [];
    for (let i = 0; i < 8; i += 1) ids.push((await api('post', '/invoices').send(netsmartz())).body.data._id);
    const results = await Promise.all(ids.map((id) => api('post', `/invoices/${id}/issue`)));
    expect(results.map((r) => r.status)).toEqual(Array(8).fill(200));
    const fy = financialYear(new Date());
    const numbers = results.map((r) => r.body.data.number).sort();
    expect(numbers).toEqual(Array.from({ length: 8 }, (_, i) => `KLY/${fy}/${String(i + 1).padStart(4, '0')}`));
  });

  it('restarts numbering in a new financial year and deleting a draft leaves no gap', async () => {
    const a = (await api('post', '/invoices').send(netsmartz({ issueDate: '2026-03-15T10:00:00+05:30' }))).body.data._id;
    const b = (await api('post', '/invoices').send(netsmartz({ issueDate: '2026-04-02T10:00:00+05:30' }))).body.data._id;
    const dropped = (await api('post', '/invoices').send(netsmartz())).body.data._id;
    const c = (await api('post', '/invoices').send(netsmartz({ issueDate: '2026-04-03T10:00:00+05:30' }))).body.data._id;
    expect((await api('post', `/invoices/${a}/issue`)).body.data.number).toBe('KLY/25-26/0001');
    expect((await api('post', `/invoices/${b}/issue`)).body.data.number).toBe('KLY/26-27/0001');
    expect((await api('delete', `/invoices/${dropped}`)).status).toBe(200);
    expect((await api('post', `/invoices/${c}/issue`)).body.data.number).toBe('KLY/26-27/0002');
  });

  it('voids an issued invoice but not a draft, and keeps its number', async () => {
    const id = (await api('post', '/invoices').send(netsmartz())).body.data._id;
    expect((await api('post', `/invoices/${id}/void`).send({})).status).toBe(409);
    const number = (await api('post', `/invoices/${id}/issue`)).body.data.number;
    const voided = await api('post', `/invoices/${id}/void`).send({ reason: 'Wrong client' });
    expect(voided.status).toBe(200);
    expect(voided.body.data).toMatchObject({ status: 'void', number, voidReason: 'Wrong client' });
    expect((await api('post', `/invoices/${id}/send`)).status).toBe(409);
  });

  it('lists custom invoices and hides other workspaces', async () => {
    await Invoice.create({ workspaceId: ws._id, number: 'KLY-AUTO-1', amountMinor: 1000, currency: 'USD' }); // existing auto invoice shape still saves
    const id = (await api('post', '/invoices').send(netsmartz())).body.data._id;
    const list = await api('get', '/invoices?kind=custom');
    expect(list.body.data.map((i) => String(i._id))).toEqual([id]);
    expect((await api('get', '/invoices')).body.data).toHaveLength(2);
    expect((await api('get', `/invoices/${id}`, otherToken)).status).toBe(404);
    expect((await api('get', `/invoices/${id}/pdf`, otherToken)).status).toBe(404);
    expect((await api('post', `/invoices/${id}/issue`, otherToken)).status).toBe(404);
    expect((await api('delete', `/invoices/${id}`, otherToken)).status).toBe(404);
    expect((await api('get', '/invoices', otherToken)).body.data).toHaveLength(0);
  });

  it('serves the PDF and a live preview (also for half-filled forms)', async () => {
    const id = (await api('post', '/invoices').send(netsmartz())).body.data._id;
    const pdf = await api('get', `/invoices/${id}/pdf`).buffer(true).parse(binary);
    expect(pdf.status).toBe(200);
    expect(pdf.headers['content-type']).toMatch(/application\/pdf/);
    expect(pdf.headers['content-disposition']).toMatch(/^inline; filename="DRAFT-[0-9A-F]{8}-verified\.pdf"$/);
    expect(pdf.body.subarray(0, 5).toString()).toBe('%PDF-');

    const preview = await api('post', '/invoices/preview').send(netsmartz()).buffer(true).parse(binary);
    expect(preview.status).toBe(200);
    expect(preview.body.subarray(0, 5).toString()).toBe('%PDF-');
    const blank = await api('post', '/invoices/preview')
      .send({ buyer: { name: '' }, items: [{ description: '', unitAmountMinor: 0, gstRate: 18 }] })
      .buffer(true)
      .parse(binary);
    expect(blank.status).toBe(200);
    expect(await Invoice.countDocuments({ kind: 'custom' })).toBe(1); // preview never saves
    expect((await api('post', '/invoices/preview').send({ buyer: { name: 'X' }, items: [] })).status).toBe(400);
  });

  it('prints every GST field on the letterhead PDF', async () => {
    const id = (await api('post', '/invoices').send(netsmartz({ notes: 'Contract basis', dueDate: '2026-12-31' }))).body.data._id;
    await api('post', `/invoices/${id}/issue`);
    const inv = await Invoice.findById(id);
    const { texts, pages, buffer } = await renderGstInvoicePdf(inv);
    const all = texts.join('\n');
    const fy = financialYear(new Date());
    for (const expected of [
      'TAX INVOICE', `KLY/${fy}/0001`, SELLER_GSTIN, `GSTIN: ${BUYER_GSTIN}`, 'PAN: ABCDE1234F', 'Netsmartz Infotech', 'Punjab (03)', 'Uttar Pradesh (09)',
      '998314', '₹25,423.73', '₹4,576.27', '₹30,000.00', 'IGST @ 18%', 'Rupees Thirty Thousand Only', 'Reverse Charge', 'IFSC: TEST0000001', 'For Klyro', 'Kartik', 'Authorised Signatory',
    ]) {
      expect(all, expected).toContain(expected);
    }
    expect(all).not.toContain('CGST');
    expect(all).not.toContain('DRAFT'); // issued invoices carry no watermark text
    expect(pages).toBe(1);
    expect(buffer.subarray(0, 5).toString()).toBe('%PDF-');
  });

  it('flows long invoices onto extra pages with the table header repeated', async () => {
    const items = Array.from({ length: 40 }, (_, i) => ({ description: `Work item ${i + 1} — a long description that wraps onto a second line in the table`, sac: '998314', quantity: 1, unitAmountMinor: 10_000, gstRate: 18 }));
    const res = await api('post', '/invoices').send(netsmartz({ items }));
    const { pages, texts } = await renderGstInvoicePdf(await Invoice.findById(res.body.data._id));
    expect(pages).toBeGreaterThan(1);
    expect(texts.filter((t) => t === 'Description').length).toBeGreaterThanOrEqual(2);
  });

  it('emails the issued PDF to the client; drafts cannot be emailed', async () => {
    const id = (await api('post', '/invoices').send(netsmartz())).body.data._id;
    expect((await api('post', `/invoices/${id}/send`)).status).toBe(409);
    await api('post', `/invoices/${id}/issue`);
    const res = await api('post', `/invoices/${id}/send`);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ sent: true, emailed: true, gatewayOrderId: null });
    const mail = vi.mocked(sendTransactional).mock.calls[0][0];
    expect(mail.to).toBe('accounts@netsmartz.example');
    expect(mail.subject).toMatch(/^Tax invoice KLY\//);
    expect(mail.attachment[0].name).toMatch(/^KLY-.*\.pdf$/);
    expect(Buffer.from(mail.attachment[0].content, 'base64').subarray(0, 5).toString()).toBe('%PDF-');
    expect((await Invoice.findById(id)).status).toBe('sent');
  });

  it('records payments against a custom invoice through the existing flow', async () => {
    const id = (await api('post', '/invoices').send(netsmartz())).body.data._id;
    await api('post', `/invoices/${id}/issue`);
    const part = await markInvoicePaid({ workspaceId: ws._id, invoiceId: id, amountMinor: 1_000_000 });
    expect(part.invoiceStatus).toBe('partially_paid');
    expect((await api('post', `/invoices/${id}/void`).send({})).status).toBe(409); // has payments
    const full = await markInvoicePaid({ workspaceId: ws._id, invoiceId: id });
    expect(full).toMatchObject({ invoiceStatus: 'paid', paidMinor: 3_000_000 });
  });

  it('keeps the automatic advance/milestone invoice flow working', async () => {
    const auto = await Invoice.create({ workspaceId: ws._id, number: 'KLY-ABC', amountMinor: 50_000, currency: 'USD', status: 'draft' });
    expect(auto.kind).toBe('auto');
    const res = await sendInvoice({ workspaceId: ws._id, invoiceId: auto._id });
    expect(res).toMatchObject({ sent: true, gatewayOrderId: 'order_test' });
  });
});
