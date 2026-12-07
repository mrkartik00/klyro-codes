import PDFDocument from 'pdfkit';
import { fileURLToPath } from 'node:url';
import { computeInvoiceTotals, formatINRNumber, amountInWords, DEFAULT_SAC } from '@klyro/shared/gst';

// Noto Sans ships the ₹ glyph, which pdfkit's built-in Helvetica does not.
const FONT_REGULAR = fileURLToPath(new URL('../../assets/fonts/NotoSans-Regular.ttf', import.meta.url));
const FONT_BOLD = fileURLToPath(new URL('../../assets/fonts/NotoSans-Bold.ttf', import.meta.url));
const LOGO_PNG = fileURLToPath(new URL('../../assets/logo.png', import.meta.url));
const SEAL_PNG = fileURLToPath(new URL('../../assets/seal.png', import.meta.url));

const C = { ink: '#0b1220', body: '#334155', muted: '#64748b', line: '#cbd5e1', soft: '#f1f5f9', blue: '#1d5fd1', sky: '#4da3ff' };
const PAGE = { w: 595.28, h: 841.89, m: 36 };
const W = PAGE.w - PAGE.m * 2;
const BOTTOM = PAGE.h - 54; // keep room for the footer

const plain = (v) => (typeof v?.toObject === 'function' ? v.toObject() : v) ?? {};
const inr = (minor) => `₹${formatINRNumber(minor)}`;
const dateIN = (d) =>
  d ? new Date(d).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' }) : '';

/**
 * Render a GST tax invoice on the Klyro letterhead.
 * @param {object} invoiceInput
 * @param {{ compress?: boolean, sealMode?: 'stamp' | 'verified' }} [opts]
 *   sealMode:
 *     'stamp'    — blank signatory box, no seal; print this and physically stamp + sign it
 *     'verified' — seal embedded; ready to email directly (default)
 */
export async function renderGstInvoicePdf(invoiceInput, { compress = true, sealMode = 'verified' } = {}) {
  const inv = plain(invoiceInput);
  const seller = plain(inv.seller);
  const buyer = plain(inv.buyer);
  const pos = plain(inv.placeOfSupply);
  const items = (inv.items ?? []).map(plain);
  const t = computeInvoiceTotals({
    items,
    taxMode: inv.taxMode ?? 'exclusive',
    sellerStateCode: seller.stateCode,
    posStateCode: pos.stateCode,
  });
  const isDraft = inv.status === 'draft';

  // bottom margin 0: pagination is handled manually and the footer sits in the bottom 54pt.
  const doc = new PDFDocument({ size: 'A4', margins: { top: PAGE.m, bottom: 0, left: PAGE.m, right: PAGE.m }, bufferPages: true, compress, info: { Title: `Tax Invoice ${inv.number ?? ''}`.trim(), Author: seller.name || 'Klyro' } });
  doc.registerFont('Body', FONT_REGULAR);
  doc.registerFont('Bold', FONT_BOLD);
  const chunks = [];
  const done = new Promise((resolve, reject) => {
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });

  const texts = [];
  // Every string goes through here so tests can assert on what was printed.
  const text = (str, x, y, { font = 'Body', size = 9, color = C.body, width, align = 'left', lineGap = 1.5 } = {}) => {
    const s = String(str ?? '');
    if (!s) return 0;
    texts.push(s);
    doc.font(font).fontSize(size).fillColor(color);
    doc.text(s, x, y, { width, align, lineGap, lineBreak: width != null });
    return doc.heightOfString(s, { width, lineGap });
  };
  const heightOf = (str, { font = 'Body', size = 9, width, lineGap = 1.5 } = {}) => {
    doc.font(font).fontSize(size);
    return str ? doc.heightOfString(String(str), { width, lineGap }) : 0;
  };
  const hline = (y, color = C.line, x1 = PAGE.m, x2 = PAGE.m + W) =>
    doc.save().moveTo(x1, y).lineTo(x2, y).lineWidth(0.6).strokeColor(color).stroke().restore();
  const gradient = (x1, y1, x2, y2) => {
    const g = doc.linearGradient(x1, y1, x2, y2);
    g.stop(0, C.sky).stop(1, C.blue);
    return g;
  };

  /* ---------- Letterhead ---------- */
  doc.rect(0, 0, PAGE.w, 8).fill(gradient(0, 0, PAGE.w, 0));
  let y = 22;
  // Real logo PNG (60×60 pt, square crop)
  const logoSize = 62;
  texts.push('{ K }');
  try {
    doc.image(LOGO_PNG, PAGE.m, y - 2, { width: logoSize, height: logoSize });
  } catch {
    // fallback to drawn text if file missing
    doc.font('Bold').fontSize(30).fill(gradient(PAGE.m, y, PAGE.m + 80, y + 30)).text('{ K }', PAGE.m, y - 2, { lineBreak: false });
  }
  const nameX = PAGE.m + logoSize + 10;
  const nameW = 250;
  text(seller.name || 'Klyro', nameX, y, { font: 'Bold', size: 17, color: C.ink, width: nameW });
  let ly = y + 24;
  if (seller.tagline) ly += text(seller.tagline, nameX, ly, { size: 8, color: C.muted, width: nameW }) + 2;
  if (seller.address) ly += text(seller.address, nameX, ly, { size: 8.5, color: C.body, width: nameW }) + 2;
  const ids = [seller.gstin && `GSTIN: ${seller.gstin}`, seller.pan && `PAN: ${seller.pan}`].filter(Boolean).join('    ');
  if (ids) ly += text(ids, nameX, ly, { font: 'Bold', size: 8.5, color: C.ink, width: nameW }) + 2;
  if (seller.state) ly += text(`State: ${seller.state}${seller.stateCode ? ` (${seller.stateCode})` : ''}`, nameX, ly, { size: 8.5, color: C.body, width: nameW });

  const contactX = PAGE.m + W - 170;
  let cy = y + 4;
  for (const line of [seller.email, seller.phone, seller.website].filter(Boolean)) {
    cy += text(line, contactX, cy, { size: 8.5, color: C.body, width: 170, align: 'right' }) + 1;
  }
  y = Math.max(ly, cy, y + logoSize + 6) + 12;
  hline(y, C.blue);
  y += 14;

  /* ---------- Title ---------- */
  text('TAX INVOICE', PAGE.m, y, { font: 'Bold', size: 15, color: C.ink, width: 250 });
  text('ORIGINAL FOR RECIPIENT', PAGE.m + W - 200, y + 4, { size: 8, color: C.muted, width: 200, align: 'right' });
  y += 28;

  /* ---------- Bill to + invoice meta ---------- */
  const colGap = 14;
  const colW = (W - colGap) / 2;
  const metaRows = [
    ['Invoice No.', inv.number || '—'],
    ['Invoice Date', dateIN(inv.issueDate ?? inv.createdAt ?? new Date())],
    ...(inv.dueDate ? [['Due Date', dateIN(inv.dueDate)]] : []),
    ...(inv.serviceFrom || inv.serviceTo ? [['Service Period', [dateIN(inv.serviceFrom), dateIN(inv.serviceTo)].filter(Boolean).join(' – ')]] : []),
    ['Place of Supply', pos.state ? `${pos.state}${pos.stateCode ? ` (${pos.stateCode})` : ''}` : '—'],
    ['Reverse Charge', inv.reverseCharge ? 'Yes' : 'No'],
  ];
  const billLines = [
    buyer.address,
    buyer.gstin && `GSTIN: ${buyer.gstin}`,
    buyer.state && `State: ${buyer.state}${buyer.stateCode ? ` (${buyer.stateCode})` : ''}`,
    buyer.email,
  ].filter(Boolean);
  const billH = 24 + heightOf(buyer.name || '—', { font: 'Bold', size: 10.5, width: colW - 20 }) + billLines.reduce((s, l) => s + heightOf(l, { size: 8.5, width: colW - 20 }) + 2, 0) + 10;
  const metaH = 24 + metaRows.length * 16 + 6;
  const boxH = Math.max(billH, metaH);
  for (const [i, label] of ['BILL TO', 'INVOICE DETAILS'].entries()) {
    const x = PAGE.m + i * (colW + colGap);
    doc.save().roundedRect(x, y, colW, boxH, 4).lineWidth(0.6).strokeColor(C.line).stroke().restore();
    doc.save().rect(x + 0.3, y + 0.3, colW - 0.6, 18).fill(C.soft).restore();
    text(label, x + 10, y + 5, { font: 'Bold', size: 7.5, color: C.blue, width: colW - 20 });
  }
  let by = y + 24;
  by += text(buyer.name || '—', PAGE.m + 10, by, { font: 'Bold', size: 10.5, color: C.ink, width: colW - 20 }) + 3;
  for (const l of billLines) by += text(l, PAGE.m + 10, by, { size: 8.5, color: C.body, width: colW - 20 }) + 2;
  const mx = PAGE.m + colW + colGap + 10;
  let my = y + 24;
  for (const [k, v] of metaRows) {
    text(k, mx, my, { size: 8.5, color: C.muted, width: 90 });
    text(v, mx + 92, my, { font: 'Bold', size: 8.5, color: C.ink, width: colW - 112 });
    my += 16;
  }
  y += boxH + 16;

  /* ---------- Items table ---------- */
  const taxCols = t.taxType === 'cgst_sgst' ? ['CGST', 'SGST'] : t.taxType === 'igst' ? ['IGST'] : [];
  const fixed = [
    { key: 'n', label: '#', w: 20, align: 'left' },
    { key: 'desc', label: 'Description', w: 0, align: 'left' },
    { key: 'sac', label: 'SAC', w: 46, align: 'left' },
    { key: 'qty', label: 'Qty', w: 30, align: 'right' },
    { key: 'rate', label: 'Rate', w: 60, align: 'right' },
    { key: 'taxable', label: 'Taxable value', w: 64, align: 'right' },
    ...taxCols.map((c) => ({ key: c, label: c, w: 56, align: 'right' })),
    { key: 'total', label: 'Total', w: 66, align: 'right' },
  ];
  fixed[1].w = W - fixed.reduce((s, c) => s + c.w, 0);
  let cx = PAGE.m;
  const cols = fixed.map((c) => ({ ...c, x: (cx += c.w) - c.w }));
  const pad = 4;

  const tableHeader = () => {
    doc.save().rect(PAGE.m, y, W, 20).fill(gradient(PAGE.m, y, PAGE.m + W, y)).restore();
    for (const c of cols) text(c.label, c.x + pad, y + 6, { font: 'Bold', size: 7.5, color: '#ffffff', width: c.w - pad * 2, align: c.align });
    y += 20;
  };
  const continuation = () => {
    doc.addPage();
    doc.rect(0, 0, PAGE.w, 8).fill(gradient(0, 0, PAGE.w, 0));
    y = 28;
    text(`${seller.name || 'Klyro'}  ·  Tax Invoice ${inv.number || ''}`, PAGE.m, y, { font: 'Bold', size: 9, color: C.ink, width: W });
    y += 22;
    tableHeader();
  };
  tableHeader();
  items.forEach((item, i) => {
    const line = t.lines[i];
    const unitTaxable = line.quantity ? Math.round(line.taxableMinor / line.quantity) : line.taxableMinor;
    const descH = heightOf(item.description, { size: 8.5, width: cols[1].w - pad * 2 });
    const rowH = Math.max(descH + 12, 28);
    if (y + rowH > BOTTOM - 40) continuation();
    const cell = (c, str, opts = {}) => text(str, c.x + pad, y + 7, { size: 8.5, color: C.ink, width: c.w - pad * 2, align: c.align, ...opts });
    cell(cols[0], String(i + 1), { color: C.muted });
    cell(cols[1], item.description);
    cell(cols[2], item.sac || DEFAULT_SAC);
    cell(cols[3], String(line.quantity));
    cell(cols[4], inr(unitTaxable));
    cell(cols[5], inr(line.taxableMinor));
    for (const [k, name] of taxCols.entries()) {
      const c = cols[6 + k];
      const amount = name === 'CGST' ? line.cgstMinor : name === 'SGST' ? line.sgstMinor : line.igstMinor;
      const rate = name === 'IGST' ? line.rate : line.rate / 2;
      cell(c, inr(amount));
      text(`${rate}%`, c.x + pad, y + 18, { size: 7, color: C.muted, width: c.w - pad * 2, align: c.align });
    }
    cell(cols[cols.length - 1], inr(line.totalMinor), { font: 'Bold' });
    y += rowH;
    hline(y);
  });
  y += 14;

  /* ---------- Totals, words, bank, signature ---------- */
  const rates = [...new Set(t.lines.map((l) => l.rate).filter(Boolean))];
  const rateLabel = (half) => (rates.length === 1 ? ` @ ${half ? rates[0] / 2 : rates[0]}%` : '');
  const totalRows = [
    ['Taxable value', t.taxableMinor],
    ...(t.taxType === 'igst' ? [[`IGST${rateLabel(false)}`, t.igstMinor]] : []),
    ...(t.taxType === 'cgst_sgst' ? [[`CGST${rateLabel(true)}`, t.cgstMinor], [`SGST${rateLabel(true)}`, t.sgstMinor]] : []),
  ];
  const wordsW = W - 250 - 16;
  const bank = inv.bankDetails ? String(inv.bankDetails) : '';
  const blockH = Math.max(
    totalRows.length * 18 + 38,
    18 + heightOf(amountInWords(t.totalMinor), { font: 'Bold', size: 9, width: wordsW }) + (inv.notes ? 18 + heightOf(inv.notes, { size: 8.5, width: wordsW }) : 0),
  );
  const bankH = bank ? 18 + heightOf(bank, { size: 8.5, width: wordsW }) : 0;
  const termsH = inv.terms ? 22 + heightOf(inv.terms, { size: 8, width: W }) : 0;
  const forLabel = `For ${seller.name || 'Klyro'}`;
  const forH = heightOf(forLabel, { font: 'Bold', size: 9, width: 200 });
  const sealSize = 56;
  const sigColH = forH + 4 + sealSize + 30;
  if (y + blockH + Math.max(bankH, sigColH) + termsH > BOTTOM) {
    doc.addPage();
    doc.rect(0, 0, PAGE.w, 8).fill(gradient(0, 0, PAGE.w, 0));
    y = 36;
  }

  const tx = PAGE.m + W - 250;
  let ty = y;
  for (const [label, amount] of totalRows) {
    text(label, tx + 8, ty, { size: 9, color: C.body, width: 130 });
    text(inr(amount), tx + 130, ty, { size: 9, color: C.ink, width: 112, align: 'right' });
    ty += 18;
  }
  doc.save().roundedRect(tx, ty + 2, 250, 26, 4).fill(gradient(tx, ty, tx + 250, ty)).restore();
  text('Total (INR)', tx + 8, ty + 9, { font: 'Bold', size: 9.5, color: '#ffffff', width: 120 });
  text(inr(t.totalMinor), tx + 120, ty + 8, { font: 'Bold', size: 11.5, color: '#ffffff', width: 122, align: 'right' });

  let wy = y;
  text('AMOUNT IN WORDS', PAGE.m, wy, { font: 'Bold', size: 7.5, color: C.blue, width: wordsW });
  wy += 12;
  wy += text(amountInWords(t.totalMinor), PAGE.m, wy, { font: 'Bold', size: 9, color: C.ink, width: wordsW }) + 8;
  if (inv.notes) {
    text('NOTES', PAGE.m, wy, { font: 'Bold', size: 7.5, color: C.blue, width: wordsW });
    wy += 12;
    text(inv.notes, PAGE.m, wy, { size: 8.5, width: wordsW });
  }
  y += blockH + 14;
  hline(y);
  y += 12;

  // Bank details (left) and authorised signatory (right).
  let bY = y;
  if (bank) {
    text('BANK DETAILS', PAGE.m, bY, { font: 'Bold', size: 7.5, color: C.blue, width: wordsW });
    bY += 12;
    bY += text(bank, PAGE.m, bY, { size: 8.5, color: C.ink, width: wordsW });
  }
  const sx = PAGE.m + W - 200;
  text(forLabel, sx, y, { font: 'Bold', size: 9, color: C.ink, width: 200, align: 'right' });
  const sealTop = y + forH + 4;
  const sealX = sx + (200 - sealSize) / 2;
  if (sealMode === 'verified') {
    // Seal embedded — safe to email directly
    try {
      doc.save().opacity(0.82).image(SEAL_PNG, sealX, sealTop, { width: sealSize, height: sealSize }).restore();
    } catch { /* seal file missing — skip gracefully */ }
  } else {
    // stamp mode — blank box, print and physically stamp + sign
    doc.save().rect(sx + 30, sealTop, 140, sealSize).lineWidth(0.5).dash(3, { space: 3 }).strokeColor(C.line).stroke().restore();
    text('Stamp & sign here', sx, sealTop + 20, { size: 7.5, color: C.line, width: 200, align: 'center' });
  }
  hline(sealTop + sealSize + 4, C.muted, sx + 20, sx + 200);
  text(inv.signatoryName || 'Authorised Signatory', sx, sealTop + sealSize + 9, { size: 8.5, color: C.body, width: 200, align: 'right' });
  if (inv.signatoryName) text('Authorised Signatory', sx, sealTop + sealSize + 21, { size: 7.5, color: C.muted, width: 200, align: 'right' });
  y = Math.max(bY, sealTop + sealSize + 30) + 6;

  if (inv.terms) {
    text('TERMS & CONDITIONS', PAGE.m, y, { font: 'Bold', size: 7.5, color: C.blue, width: W });
    y += 12;
    text(inv.terms, PAGE.m, y, { size: 8, color: C.muted, width: W });
  }

  /* ---------- Footer + draft watermark on every page ---------- */
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i += 1) {
    doc.switchToPage(i);
    if (isDraft) {
      doc.save().rotate(-35, { origin: [PAGE.w / 2, PAGE.h / 2] }).fillOpacity(0.07);
      doc.font('Bold').fontSize(110).fillColor(C.blue).text('DRAFT', 0, PAGE.h / 2 - 60, { width: PAGE.w, align: 'center', lineBreak: false });
      doc.restore();
    }
    hline(PAGE.h - 44, C.line);
    text('This is a computer-generated invoice and does not require a physical signature.', PAGE.m, PAGE.h - 36, { size: 7.5, color: C.muted, width: W - 80 });
    text(`Page ${i + 1} of ${range.count}`, PAGE.m + W - 80, PAGE.h - 36, { size: 7.5, color: C.muted, width: 80, align: 'right' });
  }

  doc.end();
  const buffer = await done;
  return { buffer, texts, pages: range.count };
}
