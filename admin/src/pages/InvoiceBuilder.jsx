import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import axios from 'axios';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Download, ExternalLink, Plus, Stamp, Trash2 } from 'lucide-react';
import { GST_RATES, INDIAN_STATES, amountInWords, formatINR, stateByCode } from '@klyro/shared/gst';
import api, { unwrap } from '../lib/api.js';
import { useToast } from '../hooks/useToast.jsx';
import { PageHeader } from '../components/PageHeader.jsx';
import { Dialog } from '../components/ui/Dialog.jsx';
import { Card, CardContent, Button, Input, Label, Select, Textarea, Spinner } from '../components/ui/index.jsx';
import { emptyForm, emptyItem, effectivePos, formFromInvoice, formProblems, formToPayload, formTotals, gstinStatus, sellerFromSettings } from '../lib/invoice.js';
import { downloadBlob } from '../lib/download.js';

const PREVIEW_DELAY_MS = 600;
const idOf = (x) => String(x?._id || x?.id || '');

export default function InvoiceBuilder() {
  const { id } = useParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();

  const settings = useQuery({ queryKey: ['settings'], queryFn: () => unwrap(api.get('/admin/settings')) });
  const seller = useMemo(() => sellerFromSettings(settings.data), [settings.data]);
  const existing = useQuery({
    queryKey: ['invoice', id],
    queryFn: () => unwrap(api.get(`/admin/billing/invoices/${id}`)),
    enabled: Boolean(id),
  });

  const [form, setForm] = useState(() => emptyForm());
  const [loadedFor, setLoadedFor] = useState(null);
  const [confirmIssue, setConfirmIssue] = useState(false);
  // Fill the form once the saved draft (or the profile defaults for a new one) has arrived.
  useEffect(() => {
    if (id && existing.data && loadedFor !== id) {
      setForm(formFromInvoice(existing.data));
      setLoadedFor(id);
    } else if (!id && settings.data && loadedFor !== 'new') {
      setForm((f) => ({ ...f, items: [emptyItem(seller.defaultSac)], signatoryName: f.signatoryName || seller.signatoryName }));
      setLoadedFor('new');
    }
  }, [id, existing.data, settings.data, loadedFor, seller]);

  const setBuyer = (patch) => setForm((f) => ({ ...f, buyer: { ...f.buyer, ...patch } }));
  const setItem = (i, patch) => setForm((f) => ({ ...f, items: f.items.map((it, idx) => (idx === i ? { ...it, ...patch } : it)) }));
  const setGstin = (value) => {
    const v = value.toUpperCase();
    const g = gstinStatus(v);
    setBuyer({ gstin: v, ...(g.status === 'valid' ? { stateCode: g.stateCode } : {}) });
  };

  const gstin = gstinStatus(form.buyer.gstin);
  const pos = effectivePos(form);
  const totals = useMemo(() => formTotals(form, seller.stateCode), [form, seller.stateCode]);
  const problems = formProblems(form);
  const inclusive = form.taxMode === 'inclusive';

  /* ---------- Live preview: the real server-rendered PDF, refreshed after typing stops ---------- */
  const [pdfUrl, setPdfUrl] = useState('');
  const [previewing, setPreviewing] = useState(false);
  const [previewError, setPreviewError] = useState('');
  const urlRef = useRef('');
  const previewKey = JSON.stringify(formToPayload(form, { preview: true }));
  const ready = id ? loadedFor === id : loadedFor === 'new';
  useEffect(() => {
    if (!ready) return undefined;
    const ctrl = new AbortController();
    const timer = setTimeout(async () => {
      setPreviewing(true);
      try {
        const res = await api.post('/admin/billing/invoices/preview', JSON.parse(previewKey), { responseType: 'blob', signal: ctrl.signal });
        const next = URL.createObjectURL(res.data);
        if (urlRef.current) URL.revokeObjectURL(urlRef.current);
        urlRef.current = next;
        setPdfUrl(next);
        setPreviewError('');
      } catch (e) {
        if (!axios.isCancel(e)) setPreviewError('Preview unavailable. Check the highlighted fields.');
      } finally {
        if (!ctrl.signal.aborted) setPreviewing(false);
      }
    }, PREVIEW_DELAY_MS);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [previewKey, ready]);
  useEffect(() => () => urlRef.current && URL.revokeObjectURL(urlRef.current), []);

  /* ---------- Save / issue ---------- */
  const save = useMutation({
    mutationFn: () => {
      const body = formToPayload(form);
      return unwrap(id ? api.patch(`/admin/billing/invoices/${id}`, body) : api.post('/admin/billing/invoices', body));
    },
  });
  const issue = useMutation({ mutationFn: (invoiceId) => unwrap(api.post(`/admin/billing/invoices/${invoiceId}/issue`)) });
  const done = () => {
    qc.invalidateQueries({ queryKey: ['invoices'] });
    qc.invalidateQueries({ queryKey: ['invoice', id] });
  };
  const onSave = async () => {
    try {
      await save.mutateAsync();
      done();
      toast.success('Draft saved');
      navigate('/invoices');
    } catch (e) {
      toast.error(e.message || 'Could not save');
    }
  };
  const onIssue = async () => {
    try {
      const saved = await save.mutateAsync();
      const issued = await issue.mutateAsync(idOf(saved));
      done();
      toast.success(`Issued as ${issued.number}`);
      navigate('/invoices');
    } catch (e) {
      toast.error(e.message || 'Could not issue');
    } finally {
      setConfirmIssue(false);
    }
  };

  if (id && existing.isLoading) {
    return (
      <div className="flex justify-center py-16">
        <Spinner />
      </div>
    );
  }
  if (id && existing.data && existing.data.status !== 'draft') {
    return <LockedInvoice invoice={existing.data} />;
  }

  const busy = save.isPending || issue.isPending;
  const taxLines =
    totals.taxType === 'igst'
      ? [['IGST', totals.igstMinor]]
      : totals.taxType === 'cgst_sgst'
        ? [['CGST', totals.cgstMinor], ['SGST', totals.sgstMinor]]
        : [];

  return (
    <div className="space-y-6">
      <PageHeader
        title={id ? 'Edit invoice' : 'New invoice'}
        description="GST tax invoice on the Klyro letterhead. The number is assigned when you issue it."
        actions={
          <Button as={Link} to="/invoices" variant="secondary">
            <ArrowLeft size={16} aria-hidden="true" /> Invoices
          </Button>
        }
      />

      {settings.data && !seller.complete && (
        <p role="alert" className="rounded-lg border border-amber-800 bg-amber-950/40 p-3 text-sm text-amber-200">
          Your business profile is missing a valid GSTIN, state or address, so invoices can be drafted but not issued.{' '}
          <Link to="/settings" className="underline">
            Open Settings
          </Link>
        </p>
      )}

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <div className="space-y-6">
          <Card>
            <CardContent className="space-y-4 p-5">
              <h2 className="text-base font-semibold">Bill to</h2>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="sm:col-span-2">
                  <Label htmlFor="cn">Client name</Label>
                  <Input id="cn" value={form.buyer.name} onChange={(e) => setBuyer({ name: e.target.value })} placeholder="Netsmartz Infotech" />
                </div>
                <div className="sm:col-span-2">
                  <Label htmlFor="ca">Billing address</Label>
                  <Textarea id="ca" rows={2} value={form.buyer.address} onChange={(e) => setBuyer({ address: e.target.value })} />
                </div>
                <div>
                  <Label htmlFor="cg">Client GSTIN</Label>
                  <Input id="cg" value={form.buyer.gstin} onChange={(e) => setGstin(e.target.value)} maxLength={15} placeholder="03ABCDE1234F1Z5" aria-describedby="cg-hint" aria-invalid={gstin.status === 'invalid'} />
                  <p id="cg-hint" role="status" className={`mt-1 text-xs ${gstin.status === 'invalid' ? 'text-red-400' : gstin.status === 'valid' ? 'text-green-400' : 'text-muted-foreground'}`}>
                    {gstin.status === 'valid' ? `Valid · ${gstin.stateName} (${gstin.stateCode})` : gstin.status === 'invalid' ? gstin.message : gstin.status === 'typing' ? 'Keep typing: 15 characters' : 'Optional for unregistered clients'}
                  </p>
                </div>
                <div>
                  <Label htmlFor="cs">Client state</Label>
                  <Select id="cs" value={gstin.status === 'valid' ? gstin.stateCode : form.buyer.stateCode} disabled={gstin.status === 'valid'} onChange={(e) => setBuyer({ stateCode: e.target.value })}>
                    <option value="">Choose state…</option>
                    {INDIAN_STATES.map((s) => (
                      <option key={s.code} value={s.code}>
                        {s.name} ({s.code})
                      </option>
                    ))}
                  </Select>
                </div>
                <div>
                  <Label htmlFor="ce">Client email</Label>
                  <Input id="ce" type="email" value={form.buyer.email} onChange={(e) => setBuyer({ email: e.target.value })} placeholder="accounts@client.com" />
                </div>
                <div>
                  <Label htmlFor="cp">Place of supply</Label>
                  <Select id="cp" value={form.placeOfSupplyCode} onChange={(e) => setForm((f) => ({ ...f, placeOfSupplyCode: e.target.value }))}>
                    <option value="">Same as client state{pos ? ` (${stateByCode(pos)?.name})` : ''}</option>
                    {INDIAN_STATES.map((s) => (
                      <option key={s.code} value={s.code}>
                        {s.name} ({s.code})
                      </option>
                    ))}
                  </Select>
                </div>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardContent className="space-y-4 p-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 className="text-base font-semibold">Line items</h2>
                <div className="flex items-center gap-2">
                  <Label htmlFor="tm" className="mb-0 text-xs text-muted-foreground">
                    Prices
                  </Label>
                  <Select id="tm" className="w-auto" value={form.taxMode} onChange={(e) => setForm((f) => ({ ...f, taxMode: e.target.value }))}>
                    <option value="inclusive">include GST</option>
                    <option value="exclusive">exclude GST</option>
                  </Select>
                </div>
              </div>
              <div className="space-y-4">
                {form.items.map((it, i) => (
                  <div key={i} className="grid grid-cols-12 items-end gap-2 rounded-lg border border-border p-3">
                    <div className="col-span-12">
                      <Label htmlFor={`d${i}`}>Description {i + 1}</Label>
                      <Textarea id={`d${i}`} rows={2} className="min-h-[64px]" value={it.description} onChange={(e) => setItem(i, { description: e.target.value })} placeholder="e.g. Design and development of new website (contract)" />
                    </div>
                    <div className="col-span-6 sm:col-span-3">
                      <Label htmlFor={`s${i}`} className="text-xs">
                        SAC
                      </Label>
                      <Input id={`s${i}`} value={it.sac} inputMode="numeric" onChange={(e) => setItem(i, { sac: e.target.value })} />
                    </div>
                    <div className="col-span-6 sm:col-span-2">
                      <Label htmlFor={`q${i}`} className="text-xs">
                        Qty
                      </Label>
                      <Input id={`q${i}`} type="number" min="0" step="any" inputMode="decimal" value={it.quantity} onChange={(e) => setItem(i, { quantity: e.target.value })} />
                    </div>
                    <div className="col-span-6 sm:col-span-3">
                      <Label htmlFor={`r${i}`} className="text-xs">
                        Rate (₹){inclusive ? ' incl. GST' : ''}
                      </Label>
                      <Input id={`r${i}`} type="number" min="0" step="0.01" inputMode="decimal" placeholder="0.00" value={it.rate} onChange={(e) => setItem(i, { rate: e.target.value })} />
                    </div>
                    <div className="col-span-4 sm:col-span-3">
                      <Label htmlFor={`g${i}`} className="text-xs">
                        GST %
                      </Label>
                      <Select id={`g${i}`} value={it.gstRate} onChange={(e) => setItem(i, { gstRate: Number(e.target.value) })}>
                        {GST_RATES.map((r) => (
                          <option key={r} value={r}>
                            {r}%
                          </option>
                        ))}
                      </Select>
                    </div>
                    <button
                      type="button"
                      aria-label={`Remove line ${i + 1}`}
                      onClick={() => setForm((f) => ({ ...f, items: f.items.length > 1 ? f.items.filter((_, idx) => idx !== i) : [emptyItem(seller.defaultSac)] }))}
                      className="col-span-2 grid h-11 place-items-center rounded-lg text-muted-foreground hover:text-destructive sm:col-span-1"
                    >
                      <Trash2 size={16} aria-hidden="true" />
                    </button>
                  </div>
                ))}
              </div>
              <Button size="sm" variant="secondary" onClick={() => setForm((f) => ({ ...f, items: [...f.items, emptyItem(seller.defaultSac)] }))}>
                <Plus size={14} aria-hidden="true" /> Add line
              </Button>

              <div className="space-y-1.5 border-t border-border pt-4 text-sm" aria-live="polite" data-testid="totals">
                <Row label="Taxable value" value={formatINR(totals.taxableMinor)} />
                {taxLines.map(([label, amount]) => (
                  <Row key={label} label={`${label}${totals.lines.length && new Set(totals.lines.map((l) => l.rate)).size === 1 ? ` @ ${label === 'IGST' ? totals.lines[0].rate : totals.lines[0].rate / 2}%` : ''}`} value={formatINR(amount)} />
                ))}
                <Row label="Total" value={formatINR(totals.totalMinor)} strong />
                <p className="pt-1 text-xs text-muted-foreground">
                  {totals.totalMinor > 0 ? amountInWords(totals.totalMinor) : 'Enter an amount to see the total in words'}
                  {' · '}
                  {totals.taxType === 'cgst_sgst' ? 'Same state: CGST + SGST' : totals.taxType === 'igst' ? `Inter-state${seller.stateName && pos ? ` (${seller.stateName} → ${stateByCode(pos)?.name})` : ''}: IGST` : 'No GST charged'}
                </p>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardContent className="space-y-4 p-5">
              <h2 className="text-base font-semibold">Details</h2>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <Label htmlFor="id">Invoice date</Label>
                  <Input id="id" type="date" value={form.issueDate} onChange={(e) => setForm((f) => ({ ...f, issueDate: e.target.value }))} />
                </div>
                <div>
                  <Label htmlFor="dd">Due date (optional)</Label>
                  <Input id="dd" type="date" value={form.dueDate} onChange={(e) => setForm((f) => ({ ...f, dueDate: e.target.value }))} />
                </div>
                <div>
                  <Label htmlFor="sf">Service period from (optional)</Label>
                  <Input id="sf" type="date" value={form.serviceFrom} onChange={(e) => setForm((f) => ({ ...f, serviceFrom: e.target.value }))} />
                </div>
                <div>
                  <Label htmlFor="st">Service period to (optional)</Label>
                  <Input id="st" type="date" value={form.serviceTo} onChange={(e) => setForm((f) => ({ ...f, serviceTo: e.target.value }))} />
                </div>
                <div className="sm:col-span-2">
                  <Label htmlFor="nt">Notes</Label>
                  <Textarea id="nt" rows={2} value={form.notes} onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))} placeholder="Shown under the amount in words" />
                </div>
                <div className="sm:col-span-2">
                  <Label htmlFor="tc">Terms &amp; conditions</Label>
                  <Textarea id="tc" rows={3} value={form.terms} onChange={(e) => setForm((f) => ({ ...f, terms: e.target.value }))} />
                </div>
                <div>
                  <Label htmlFor="sg">Authorised signatory</Label>
                  <Input id="sg" value={form.signatoryName} onChange={(e) => setForm((f) => ({ ...f, signatoryName: e.target.value }))} />
                </div>
                <label className="flex items-center gap-2 self-end pb-2.5 text-sm">
                  <input type="checkbox" className="h-4 w-4" checked={form.reverseCharge} onChange={(e) => setForm((f) => ({ ...f, reverseCharge: e.target.checked }))} />
                  Tax payable on reverse charge
                </label>
              </div>
            </CardContent>
          </Card>

          <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
            <Button onClick={onSave} disabled={busy || problems.length > 0} variant="secondary">
              {save.isPending && !issue.isPending ? 'Saving…' : 'Save draft'}
            </Button>
            <Button onClick={() => setConfirmIssue(true)} disabled={busy || problems.length > 0 || !seller.complete}>
              Issue invoice
            </Button>
            {problems.length > 0 && (
              <p className="text-xs text-muted-foreground" role="status">
                {problems[0]}
              </p>
            )}
          </div>
        </div>

        <div className="xl:sticky xl:top-4 xl:self-start">
          <Card>
            <CardContent className="space-y-3 p-3">
              <div className="flex items-center justify-between gap-3 px-2 pt-1">
                <h2 className="text-sm font-semibold">Live preview</h2>
                <div className="flex items-center gap-3 text-xs text-muted-foreground">
                  {previewing && <Spinner className="h-4 w-4" />}
                  {pdfUrl && (
                    <a href={pdfUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 underline">
                      Open <ExternalLink size={12} aria-hidden="true" />
                    </a>
                  )}
                </div>
              </div>
              {previewError && (
                <p role="alert" className="px-2 text-xs text-amber-300">
                  {previewError}
                </p>
              )}
              {pdfUrl ? (
                <iframe title="Invoice preview" src={`${pdfUrl}#toolbar=0&navpanes=0&view=FitH`} className="h-[70dvh] min-h-[480px] w-full rounded-lg border border-border bg-white xl:h-[calc(100dvh-9rem)]" />
              ) : (
                <div className="grid h-[480px] place-items-center rounded-lg border border-dashed border-border text-sm text-muted-foreground">{previewing ? 'Rendering…' : 'Preview appears as you fill the form'}</div>
              )}
            </CardContent>
          </Card>
        </div>
      </div>

      <Dialog open={confirmIssue} onClose={() => setConfirmIssue(false)} title="Issue this invoice?">
        <p className="text-sm text-muted-foreground">
          It gets the next GST invoice number and becomes locked. To change it later you must void it and create a new one. Total {formatINR(totals.totalMinor)}.
        </p>
        <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button variant="ghost" onClick={() => setConfirmIssue(false)}>
            Cancel
          </Button>
          <Button onClick={onIssue} disabled={busy}>
            {busy ? 'Issuing…' : 'Issue invoice'}
          </Button>
        </div>
      </Dialog>
    </div>
  );
}

function Row({ label, value, strong }) {
  return (
    <div className={`flex items-center justify-between ${strong ? 'text-base font-semibold' : 'text-muted-foreground'}`}>
      <span>{label}</span>
      <span className={strong ? '' : 'text-foreground'}>{value}</span>
    </div>
  );
}

/** Issued / paid / void invoices are read-only: show the saved PDF. */
function LockedInvoice({ invoice }) {
  const [url, setUrl] = useState('');
  const toast = useToast();
  useEffect(() => {
    let revoked = '';
    let alive = true;
    api
      .get(`/admin/billing/invoices/${idOf(invoice)}/pdf`, { responseType: 'blob' })
      .then((res) => {
        if (!alive) return;
        revoked = URL.createObjectURL(res.data);
        setUrl(revoked);
      })
      .catch(() => alive && toast.error('Could not load the PDF'));
    return () => {
      alive = false;
      if (revoked) URL.revokeObjectURL(revoked);
    };
  }, [invoice, toast]);
  return (
    <div className="space-y-6">
      <PageHeader
        title={invoice.number}
        description="Issued invoices are locked. Void it from the list if it needs to change."
        actions={
          <>
            <Button as={Link} to="/invoices" variant="secondary">
              <ArrowLeft size={16} aria-hidden="true" /> Invoices
            </Button>
            <div className="flex overflow-hidden rounded-lg border border-border">
              <Button variant="ghost" className="rounded-none border-0 border-r border-border px-3" onClick={() => downloadBlob(`/admin/billing/invoices/${idOf(invoice)}/pdf?download=1&mode=stamp`, `${invoice.number.replace(/[^A-Za-z0-9-]+/g, '-')}-stamp.pdf`).catch(() => toast.error('Download failed'))} title="Blank signatory box — print, stamp and sign">
                <Stamp size={16} aria-hidden="true" /> Stamp
              </Button>
              <Button variant="ghost" className="rounded-none border-0 px-3" onClick={() => downloadBlob(`/admin/billing/invoices/${idOf(invoice)}/pdf?download=1&mode=verified`, `${invoice.number.replace(/[^A-Za-z0-9-]+/g, '-')}-verified.pdf`).catch(() => toast.error('Download failed'))} title="Seal embedded — ready to email">
                <Download size={16} aria-hidden="true" /> Verified
              </Button>
            </div>
          </>
        }
      />
      {url ? <iframe title="Invoice" src={url} className="h-[80dvh] w-full rounded-lg border border-border bg-white" /> : <Spinner />}
    </div>
  );
}
