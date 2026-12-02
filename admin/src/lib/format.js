// Money is stored as integer minor units + a currency code.
export function formatMoney(minor, currency = 'USD') {
  const amount = (Number(minor) || 0) / 100;
  try {
    // Rupees use Indian digit grouping (₹1,00,000.00); other currencies stay en-US.
    return new Intl.NumberFormat(currency === 'INR' ? 'en-IN' : 'en-US', {
      style: 'currency',
      currency,
    }).format(amount);
  } catch {
    return `${currency} ${amount.toFixed(2)}`;
  }
}

export function toMinor(major) {
  return Math.round((Number(major) || 0) * 100);
}

export function formatDate(value) {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/** Date only, no time, in India time: 02 Dec 2026. */
export function formatDay(value) {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' });
}

export function classNames(...parts) {
  return parts.filter(Boolean).join(' ');
}
