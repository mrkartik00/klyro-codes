import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as jestDomMatchers from '@testing-library/jest-dom/matchers';
import { render, screen, waitFor, cleanup, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { gstinCheckChar } from '@klyro/shared/gst';

vi.mock('../lib/api.js', async (orig) => {
  const m = await orig();
  return { ...m, default: { get: vi.fn(), put: vi.fn(), post: vi.fn() } };
});
const { default: api } = await import('../lib/api.js');
const { ToastProvider } = await import('../hooks/useToast.jsx');
const { default: Settings, profileToSave } = await import('./Settings.jsx');

expect.extend(jestDomMatchers);
const env = (data) => ({ data: { success: true, data } });
const gstin = (state, pan) => {
  const f = `${state}${pan}1Z`;
  return f + gstinCheckChar(f);
};

beforeEach(() => {
  vi.clearAllMocks();
  api.get.mockImplementation(async (url) => env(url === '/admin/settings' ? [{ key: 'businessProfile', value: { name: 'Klyro', address: 'Lucknow' } }] : []));
  api.put.mockResolvedValue(env({ saved: true }));
});
afterEach(cleanup);

const mount = () =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ToastProvider>
        <MemoryRouter>
          <Settings />
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  );

describe('Settings GST details', () => {
  it('shows live GSTIN feedback, fills the state, and saves the GST profile', async () => {
    mount();
    const input = await screen.findByLabelText('GSTIN');
    fireEvent.change(input, { target: { value: '09ABCDE1234F1Z0' } });
    expect(await screen.findByText('GSTIN check digit does not match')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save profile' })).toBeDisabled();

    const good = gstin('09', 'ABCDE1234F');
    fireEvent.change(input, { target: { value: good.toLowerCase() } });
    expect(await screen.findByText('Valid · Uttar Pradesh (09)')).toBeInTheDocument();
    expect(screen.getByLabelText('State')).toHaveValue('09');
    expect(screen.getByLabelText('State')).toBeDisabled();
    fireEvent.change(screen.getByLabelText('PAN'), { target: { value: 'abcde1234f' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));
    await waitFor(() => expect(api.put).toHaveBeenCalledWith('/admin/settings/businessProfile', expect.anything()));
    expect(api.put.mock.calls[0][1].value).toMatchObject({ name: 'Klyro', gstin: good, taxId: good, pan: 'ABCDE1234F', stateCode: '09', defaultSac: '998314' });
  });

  it('rejects a malformed PAN', async () => {
    mount();
    fireEvent.change(await screen.findByLabelText('PAN'), { target: { value: 'ABC' } });
    expect(screen.getByText('PAN looks like ABCDE1234F')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save profile' })).toBeDisabled();
  });

  it('profileToSave keeps the legacy taxId in step with the GSTIN', () => {
    const g = gstin('03', 'AAACN1234Q');
    expect(profileToSave({ gstin: ` ${g.toLowerCase()} `, pan: ' abcde1234f', stateCode: '', taxId: 'old' })).toMatchObject({ gstin: g, taxId: g, pan: 'ABCDE1234F', stateCode: '03' });
    expect(profileToSave({ gstin: '', pan: '', stateCode: '07', taxId: 'VAT123' })).toMatchObject({ taxId: 'VAT123', stateCode: '07' });
  });
});
