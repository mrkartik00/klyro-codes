import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Ban, BadgeCheck, Download, Mail, Pencil, Plus, Trash2, FileCheck, Stamp } from 'lucide-react';
import api, { unwrap } from '../lib/api.js';
import { useToast } from '../hooks/useToast.jsx';
import { formatMoney, formatDay, toMinor } from '../lib/format.js';
import { downloadBlob } from '../lib/download.js';
import { PageHeader } from '../components/PageHeader.jsx';
import { Dialog } from '../components/ui/Dialog.jsx';
import { Card, CardContent, Button, Input, Label, Badge, Spinner, EmptyState, TableWrap } from '../components/ui/index.jsx';

const idOf = (x) => String(x?._id || x?.id || '');
export const STATUS_TONE = { draft: 'default', sent: 'primary', partially_paid: 'warning', paid: 'success', void: 'destructive' };
export const STATUS_LABEL = { draft: 'Draft', sent: 'Issued', partially_paid: 'Part paid', paid: 'Paid', void: 'Void' };
const fileName = (inv) => `${inv.number.replace(/[^A-Za-z0-9-]+/g, '-')}.pdf`;

export default function Invoices() {
  const qc = useQueryClient();
  const toast = useToast();
  const [dialog, setDialog] = useState(null); // { type: 'issue'|'void'|'paid'|'delete', invoice }
  const [reason, setReason] = useState('');
  const [amount, setAmount] = useState('');

  const { data, isLoading, isError } = useQuery({
    queryKey: ['invoices', 'custom'],
    queryFn: () => unwrap(api.get('/admin/billing/invoices', { params: { kind: 'custom', limit: 100 } })),
  });
  const rows = Array.isArray(data) ? data : data?.items || [];

  const close = () => {
    setDialog(null);
    setReason('');
    setAmount('');
  };
  const run = useMutation({
    mutationFn: ({ type, invoice }) => {
      const id = idOf(invoice);
      if (type === 'issue') return unwrap(api.post(`/admin/billing/invoices/${id}/issue`));
      if (type === 'void') return unwrap(api.post(`/admin/billing/invoices/${id}/void`, { reason: reason.trim() || undefined }));
      if (type === 'delete') return unwrap(api.delete(`/admin/billing/invoices/${id}`));
      if (type === 'email') return unwrap(api.post(`/admin/billing/invoices/${id}/send`));
      return unwrap(api.post(`/admin/billing/invoices/${id}/mark-paid`, amount ? { amountMinor: toMinor(amount) } : {}));
    },
    onSuccess: (result, { type }) => {
      qc.invalidateQueries({ queryKey: ['invoices'] });
      const msg = {
        issue: `Issued as ${result?.number}`,
        void: 'Invoice voided',
        delete: 'Draft deleted',
        paid: 'Payment recorded',
        email: result?.emailed ? 'Invoice emailed to the client' : 'No client email on the invoice, so nothing was sent',
      }[type];
      (type === 'email' && !result?.emailed ? toast.info : toast.success)(msg);
      close();
    },
    onError: (e) => toast.error(e.message || 'Action failed'),
  });

  const open = (type, invoice) => {
    setAmount(type === 'paid' ? String((invoice.amountMinor - (invoice.paidMinor || 0)) / 100) : '');
    setDialog({ type, invoice });
  };
  const download = (inv, mode = 'verified') => downloadBlob(`/admin/billing/invoices/${idOf(inv)}/pdf?download=1&mode=${mode}`, `${fileName(inv).replace('.pdf', '')}-${mode}.pdf`).catch(() => toast.error('Download failed'));

  return (
    <div className="space-y-6">
      <PageHeader
        title="Invoices"
        description="GST tax invoices on the Klyro letterhead. Drafts can change; issued invoices get a GST number and are locked."
        actions={
          <Button as={Link} to="/invoices/new">
            <Plus size={16} aria-hidden="true" /> New invoice
          </Button>
        }
      />

      <Card>
        <CardContent className="p-5">
          {isLoading ? (
            <div className="flex justify-center py-10">
              <Spinner />
            </div>
          ) : isError ? (
            <EmptyState title="Could not load invoices" hint="Refresh the page to try again." />
          ) : rows.length === 0 ? (
            <EmptyState title="No invoices yet" hint="Create the first one with “New invoice”." />
          ) : (
            <TableWrap>
              <table className="text-sm">
                <thead>
                  <tr className="border-b border-border text-left text-xs uppercase tracking-wide text-muted-foreground">
                    <th className="py-2 pr-3 font-medium">Number</th>
                    <th className="py-2 pr-3 font-medium">Client</th>
                    <th className="py-2 pr-3 font-medium">Date</th>
                    <th className="py-2 pr-3 text-right font-medium">Total</th>
                    <th className="py-2 pr-3 font-medium">Status</th>
                    <th className="py-2 text-right font-medium">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {rows.map((inv) => {
                    const draft = inv.status === 'draft';
                    const open_ = inv.status === 'sent' || inv.status === 'partially_paid';
                    return (
                      <tr key={idOf(inv)}>
                        <td className="py-3 pr-3 font-medium">{draft ? <span className="text-muted-foreground">Draft</span> : <Link to={`/invoices/${idOf(inv)}`} className="hover:underline">{inv.number}</Link>}</td>
                        <td className="py-3 pr-3">{inv.buyer?.name || '—'}</td>
                        <td className="py-3 pr-3 whitespace-nowrap text-muted-foreground">{formatDay(inv.issueDate || inv.createdAt)}</td>
                        <td className="py-3 pr-3 text-right font-medium whitespace-nowrap">{formatMoney(inv.amountMinor, inv.currency || 'INR')}</td>
                        <td className="py-3 pr-3">
                          <Badge variant={STATUS_TONE[inv.status] || 'default'}>{STATUS_LABEL[inv.status] || inv.status}</Badge>
                        </td>
                        <td className="py-3">
                          <div className="flex flex-wrap justify-end gap-1.5">
                            {draft && (
                              <Button as={Link} to={`/invoices/${idOf(inv)}/edit`} size="sm" variant="secondary" aria-label={`Edit draft for ${inv.buyer?.name}`}>
                                <Pencil size={14} aria-hidden="true" /> Edit
                              </Button>
                            )}
                            {draft && (
                              <Button size="sm" onClick={() => open('issue', inv)}>
                                <FileCheck size={14} aria-hidden="true" /> Issue
                              </Button>
                            )}
                            <div className="flex overflow-hidden rounded-lg border border-border">
                              <Button size="sm" variant="ghost" className="rounded-none border-0 border-r border-border px-2.5" onClick={() => download(inv, 'stamp')} aria-label={`Stamp copy of ${inv.number}`} title="Blank signatory box — print, then physically stamp and sign">
                                <Stamp size={14} aria-hidden="true" /> Stamp
                              </Button>
                              <Button size="sm" variant="ghost" className="rounded-none border-0 px-2.5" onClick={() => download(inv, 'verified')} aria-label={`Verified copy of ${inv.number}`} title="Seal embedded — ready to email directly">
                                <Download size={14} aria-hidden="true" /> Verified
                              </Button>
                            </div>                            {open_ && (
                              <Button size="sm" variant="secondary" onClick={() => run.mutate({ type: 'email', invoice: inv })} disabled={run.isPending} aria-label={`Email ${inv.number} to client`}>
                                <Mail size={14} aria-hidden="true" /> Email
                              </Button>
                            )}
                            {open_ && (
                              <Button size="sm" variant="success" onClick={() => open('paid', inv)}>
                                <BadgeCheck size={14} aria-hidden="true" /> Paid
                              </Button>
                            )}
                            {open_ && !inv.paidMinor && (
                              <Button size="sm" variant="ghost" onClick={() => open('void', inv)} aria-label={`Void ${inv.number}`}>
                                <Ban size={14} aria-hidden="true" />
                              </Button>
                            )}
                            {draft && (
                              <Button size="sm" variant="ghost" onClick={() => open('delete', inv)} aria-label="Delete draft">
                                <Trash2 size={14} aria-hidden="true" />
                              </Button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </TableWrap>
          )}
        </CardContent>
      </Card>

      <Dialog open={Boolean(dialog)} onClose={close} title={{ issue: 'Issue this invoice?', void: 'Void this invoice?', paid: 'Record payment', delete: 'Delete this draft?' }[dialog?.type] || ''}>
        {dialog && (
          <div className="space-y-4">
            {dialog.type === 'issue' && (
              <p className="text-sm text-muted-foreground">
                {dialog.invoice.buyer?.name} · {formatMoney(dialog.invoice.amountMinor, 'INR')}. It gets the next GST number and becomes locked.
              </p>
            )}
            {dialog.type === 'void' && (
              <>
                <p className="text-sm text-muted-foreground">{dialog.invoice.number} stays on record as void and its number is not reused.</p>
                <div>
                  <Label htmlFor="vr">Reason (optional)</Label>
                  <Input id="vr" value={reason} onChange={(e) => setReason(e.target.value)} />
                </div>
              </>
            )}
            {dialog.type === 'paid' && (
              <div>
                <Label htmlFor="pa">Amount received (₹)</Label>
                <Input id="pa" type="number" min="0" step="0.01" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
                <p className="mt-1 text-xs text-muted-foreground">Outstanding {formatMoney(dialog.invoice.amountMinor - (dialog.invoice.paidMinor || 0), 'INR')}. Leave as is for full payment.</p>
              </div>
            )}
            {dialog.type === 'delete' && <p className="text-sm text-muted-foreground">Drafts have no invoice number yet, so nothing is lost from the numbering.</p>}
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <Button variant="ghost" onClick={close}>
                Cancel
              </Button>
              <Button variant={dialog.type === 'void' || dialog.type === 'delete' ? 'destructive' : 'primary'} onClick={() => run.mutate(dialog)} disabled={run.isPending}>
                {run.isPending ? 'Working…' : { issue: 'Issue', void: 'Void invoice', paid: 'Record payment', delete: 'Delete' }[dialog.type]}
              </Button>
            </div>
          </div>
        )}
      </Dialog>
    </div>
  );
}
