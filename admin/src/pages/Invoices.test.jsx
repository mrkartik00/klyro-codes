import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as jestDomMatchers from '@testing-library/jest-dom/matchers';
import { render, screen, waitFor, within, cleanup, fireEvent } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { gstinCheckChar } from '@klyro/shared/gst';

vi.mock('../lib/api.js', async (orig) => {
  const m = await orig();
  return { ...m, default: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() } };
});
const { default: api } = await import('../lib/api.js');
const { ToastProvider } = await import('../hooks/useToast.jsx');
const { default: Invoices } = await import('./Invoices.jsx');
const { default: InvoiceBuilder } = await import('./InvoiceBuilder.jsx');

const gstin = (state, pan) => {
  const f = `${state}${pan}1Z`;
  return f + gstinCheckChar(f);
};
const SELLER = gstin('09', 'ABCDE1234F');
const BUYER = gstin('03', 'AAACN1234Q');
expect.extend(jestDomMatchers);

// Minimal stand-in for user-event (not installed): each call is one change/click event.
const userEvent = {
  type: async (el, text) => fireEvent.change(el, { target: { value: text } }),
  selectOptions: async (el, value) => fireEvent.change(el, { target: { value } }),
  click: async (el) => fireEvent.click(el),
};
const env = (data) => ({ data: { success: true, data } });

const settingsRows = [{ key: 'businessProfile', value: { name: 'Klyro', gstin: SELLER, address: 'Lucknow', signatoryName: 'Kartik' } }];

function renderAt(path, routes) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <ToastProvider>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            {routes}
            <Route path="/invoices" element={<div>list page</div>} />
          </Routes>
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  URL.createObjectURL = vi.fn(() => 'blob:preview');
  URL.revokeObjectURL = vi.fn();
});
afterEach(cleanup);

describe('Invoices list', () => {
  const rows = [
    { _id: 'a', number: 'DRAFT-1A2B3C4D', status: 'draft', buyer: { name: 'Draft Client' }, amountMinor: 1_000_000, currency: 'INR', createdAt: '2026-12-02T00:00:00Z' },
    { _id: 'b', number: 'KLY/26-27/0001', status: 'sent', buyer: { name: 'Netsmartz Infotech' }, amountMinor: 3_000_000, currency: 'INR', issueDate: '2026-12-02T00:00:00Z' },
    { _id: 'c', number: 'KLY/26-27/0002', status: 'paid', buyer: { name: 'Paid Co' }, amountMinor: 10_000_000, currency: 'INR', issueDate: '2026-12-02T00:00:00Z' },
  ];

  it('shows invoices with Indian formatting, status labels and the right actions per status', async () => {
    api.get.mockResolvedValue(env(rows));
    renderAt('/invoices-list', <Route path="/invoices-list" element={<Invoices />} />);
    expect(await screen.findByText('Netsmartz Infotech')).toBeInTheDocument();
    expect(api.get).toHaveBeenCalledWith('/admin/billing/invoices', { params: { kind: 'custom', limit: 100 } });
    expect(screen.getByText('₹30,000.00')).toBeInTheDocument();
    expect(screen.getByText('₹1,00,000.00')).toBeInTheDocument();
    expect(screen.getByText('KLY/26-27/0001')).toBeInTheDocument();
    expect(screen.getByText('Issued')).toBeInTheDocument();
    expect(screen.getByText('Paid', { selector: 'span' })).toBeInTheDocument();

    const draftRow = screen.getByText('Draft Client').closest('tr');
    expect(within(draftRow).getByText('Issue')).toBeInTheDocument();
    expect(within(draftRow).getByLabelText('Delete draft')).toBeInTheDocument();
    const issuedRow = screen.getByText('Netsmartz Infotech').closest('tr');
    expect(within(issuedRow).queryByText('Issue')).toBeNull();
    expect(within(issuedRow).getByLabelText('Email KLY/26-27/0001 to client')).toBeInTheDocument();
    expect(within(issuedRow).getByLabelText('Void KLY/26-27/0001')).toBeInTheDocument();
    const paidRow = screen.getByText('Paid Co').closest('tr');
    expect(within(paidRow).queryByLabelText(/Void/)).toBeNull();
    expect(within(paidRow).getByLabelText('Download PDF for KLY/26-27/0002')).toBeInTheDocument();
  });

  it('issues a draft after confirmation', async () => {
    api.get.mockResolvedValue(env(rows));
    api.post.mockResolvedValue(env({ number: 'KLY/26-27/0003' }));
    renderAt('/invoices-list', <Route path="/invoices-list" element={<Invoices />} />);
    const draftRow = (await screen.findByText('Draft Client')).closest('tr');
    await userEvent.click(within(draftRow).getByText('Issue'));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText(/next GST number/)).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Issue' }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith('/admin/billing/invoices/a/issue'));
  });

  it('shows an empty state', async () => {
    api.get.mockResolvedValue(env([]));
    renderAt('/invoices-list', <Route path="/invoices-list" element={<Invoices />} />);
    expect(await screen.findByText('No invoices yet')).toBeInTheDocument();
  });
});

describe('Invoice builder', () => {
  const mountBuilder = () => {
    api.get.mockImplementation(async (url) => (url === '/admin/settings' ? env(settingsRows) : env(null)));
    api.post.mockImplementation(async (url) => (url.endsWith('/preview') ? { data: new Blob(['%PDF-']) } : env({ _id: 'new1', number: 'DRAFT-X' })));
    return renderAt('/invoices/new', <Route path="/invoices/new" element={<InvoiceBuilder />} />);
  };
  const previewCalls = () => api.post.mock.calls.filter(([url]) => url.endsWith('/preview'));

  it('builds the Netsmartz invoice: totals, IGST, words, and the saved request body', async () => {
    mountBuilder();
    await screen.findByLabelText('Client name');
    await userEvent.type(screen.getByLabelText('Client name'), 'Netsmartz Infotech');
    await userEvent.type(screen.getByLabelText('Client GSTIN'), BUYER);
    expect(await screen.findByText('Valid · Punjab (03)')).toBeInTheDocument();
    expect(screen.getByLabelText('Client state')).toHaveValue('03');
    await userEvent.type(screen.getByLabelText('Description 1'), 'Website management and rebuild (contract)');
    await userEvent.type(screen.getByLabelText(/^Rate/), '30000');

    const totals = screen.getByTestId('totals');
    expect(within(totals).getByText('₹25,423.73')).toBeInTheDocument();
    expect(within(totals).getByText('IGST @ 18%')).toBeInTheDocument();
    expect(within(totals).getByText('₹4,576.27')).toBeInTheDocument();
    expect(within(totals).getAllByText('₹30,000.00').length).toBeGreaterThan(0);
    expect(totals).toHaveTextContent('Rupees Thirty Thousand Only');
    expect(totals).toHaveTextContent('Inter-state (Uttar Pradesh → Punjab): IGST');
    expect(totals).not.toHaveTextContent('CGST');

    await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith('/admin/billing/invoices', expect.anything()));
    const body = api.post.mock.calls.find(([url]) => url === '/admin/billing/invoices')[1];
    expect(body).toMatchObject({
      buyer: { name: 'Netsmartz Infotech', gstin: BUYER, stateCode: '03' },
      placeOfSupplyCode: '03',
      taxMode: 'inclusive',
      items: [{ description: 'Website management and rebuild (contract)', sac: '998314', quantity: 1, unitAmountMinor: 3_000_000, gstRate: 18 }],
    });
    expect(await screen.findByText('list page')).toBeInTheDocument(); // navigates back to the list
  });

  it('switches to CGST + SGST when the place of supply is the seller state', async () => {
    mountBuilder();
    await userEvent.type(await screen.findByLabelText('Client name'), 'Local Co');
    await userEvent.selectOptions(screen.getByLabelText('Client state'), '09');
    await userEvent.type(screen.getByLabelText('Description 1'), 'Work');
    await userEvent.type(screen.getByLabelText(/^Rate/), '1000');
    const totals = screen.getByTestId('totals');
    expect(totals).toHaveTextContent('CGST @ 9%');
    expect(totals).toHaveTextContent('SGST @ 9%');
    expect(totals).toHaveTextContent('Same state: CGST + SGST');
    expect(totals).not.toHaveTextContent('IGST');
  });

  it('flags an invalid GSTIN and blocks saving', async () => {
    mountBuilder();
    await userEvent.type(await screen.findByLabelText('Client name'), 'X');
    await userEvent.type(screen.getByLabelText('Client GSTIN'), '03AAACN1234Q1Z0');
    expect((await screen.findAllByText('GSTIN check digit does not match')).length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: 'Save draft' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Issue invoice' })).toBeDisabled();
  });

  it('debounces the live preview: many keystrokes send a single request', async () => {
    mountBuilder();
    const name = await screen.findByLabelText('Client name');
    await waitFor(() => expect(previewCalls().length).toBe(1), { timeout: 3000 }); // initial render
    api.post.mockClear();
    api.post.mockImplementation(async () => ({ data: new Blob(['%PDF-']) }));
    for (const value of ['N', 'Ne', 'Net', 'Nets', 'Netsmartz']) fireEvent.change(name, { target: { value } });
    expect(previewCalls().length).toBe(0); // still waiting for typing to stop
    await waitFor(() => expect(previewCalls().length).toBe(1), { timeout: 3000 });
    expect(previewCalls()[0][1].buyer.name).toBe('Netsmartz');
    await waitFor(() => expect(screen.getByTitle('Invoice preview')).toHaveAttribute('src', expect.stringContaining('blob:preview')));
  });

  it('warns when the business profile cannot issue invoices yet', async () => {
    api.get.mockImplementation(async (url) => (url === '/admin/settings' ? env([]) : env(null)));
    api.post.mockResolvedValue({ data: new Blob(['x']) });
    renderAt('/invoices/new', <Route path="/invoices/new" element={<InvoiceBuilder />} />);
    expect(await screen.findByRole('alert')).toHaveTextContent(/missing a valid GSTIN/);
    expect(screen.getByRole('button', { name: 'Issue invoice' })).toBeDisabled();
  });
});
