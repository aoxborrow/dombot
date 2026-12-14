import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ExchangeRates } from '../../../shared/exchange-rates';
import { buildSaleRecords } from '../../../shared/sales';
import { SalesCards } from './SalesCards';

vi.mock('../../store/app', () => ({}));

describe('SalesCards', () => {
  const rows = buildSaleRecords({
    events: [
      {
        id: '1',
        domain: 'example.com',
        date: '2026-01-01',
        type: 'sold',
        source: 'user',
        amount: '100.00',
        currency: 'USD',
        fees: '5.00',
        createdAt: 1,
        updatedAt: null,
      },
    ],
    marketSales: [],
  });
  const render = (pendingView: boolean) =>
    renderToStaticMarkup(
      createElement(SalesCards, {
        rows: pendingView ? [] : rows,
        pendingView,
        currency: 'USD',
        fx: new ExchangeRates({}, new Map()),
        money: (amount) => amount,
        compact: String,
      }),
    );

  it('explains partial coverage and distinguishes net from payment', () => {
    const html = render(false);
    expect(html).toContain('About Profit');
    expect(html).toContain('gross covers 1, net 1, profit 0 and ROI 0');
    expect(html).toContain('does not confirm payment');
  });

  it('explains expected proceeds separately for pending sales', () => {
    const html = render(true);
    expect(html).toContain('About Expected net');
    expect(html).not.toContain('About Profit');
  });
});
