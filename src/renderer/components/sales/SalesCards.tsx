import { useMemo } from 'react';
import {
  ArrowRightLeft,
  CircleDollarSign,
  Clock,
  Coins,
  Gem,
  Info,
  Receipt,
  TrendingUp,
  TriangleAlert,
  Wallet,
} from 'lucide-react';
import type { ExchangeRates } from '../../../shared/exchange-rates';
import { recordIn, saleTotalsIn, type SaleRecord } from '../../../shared/sales';
import { cn } from '@/lib/utils';
import { isPending } from '../../lib/sales';
import { Popover, PopoverContent, PopoverTrigger } from '../ui/popover';
import { StatCard, StatCardRow } from '../StatCard';

// The cards above the Sales table: the sales the view and filters leave,
// added up, so a filter on market, TLD, registrar or date shows that
// slice's totals. In the table's column order: how many, gross (with the
// average), net (with how many lack fees), profit (with ROI), then fees
// (their share of the price) as a fifth from 1200px; holding time stays in the
// table. All in one currency, your preferred one (or the one the Currency
// filter picks): a sale in another is converted at its month's average
// (docs/exchange-rates.md), and the line under the cards says how many
// were, and which sales DomBot couldn't convert and left out.
// The Pending view swaps gross, net and profit (nothing's paid yet) for
// what the pending sales wait on, you or the transfer, then what they're
// worth: their price and, as a fifth, the net expected. Amounts are whole,
// with the exact one on hover.

const plural = (n: number, word: string) =>
  `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;

/** "45 days", "8 months", "2.4 years". */
export function heldFor(days: number): string {
  if (days < 60) return `${days} day${days === 1 ? '' : 's'}`;
  if (days < 730) return `${Math.round(days / 30.44)} months`;
  return `${(days / 365.25).toFixed(1)} years`;
}

function metric(label: string, definition: string) {
  return (
    <Popover>
      <PopoverTrigger
        type="button"
        className="inline-flex max-w-full items-center gap-1 hover:text-foreground"
        title={definition}
        aria-label={`About ${label}`}
      >
        <span className="truncate">{label}</span>
        <Info aria-hidden className="size-3 shrink-0" />
      </PopoverTrigger>
      <PopoverContent className="text-sm" aria-label={label}>
        {definition}
      </PopoverContent>
    </Popover>
  );
}

export function SalesCards({
  rows,
  pendingView,
  currency,
  fx,
  money,
  compact,
}: {
  /** The sales the table shows. */
  rows: readonly SaleRecord[];
  /** The Pending view: only unfinished sales. */
  pendingView: boolean;
  /** What the totals are in. */
  currency: string;
  fx: ExchangeRates;
  money: (
    amount: string | null,
    currency: string | null,
    whole?: boolean,
  ) => string | null;
  /** A compact whole amount: "$4.2k". */
  compact: (n: number, currency: string) => string;
}) {
  const { t, count, pending, waiting, value, expected } = useMemo(() => {
    // Each sale in `currency`; one DomBot can't convert is left out.
    const converted = rows.flatMap((r) => {
      const c = recordIn(r, currency, fx);
      return c ? [c.record] : [];
    });
    return {
      t: saleTotalsIn(rows, currency, fx),
      // Sales without a price still count as sales (the first card), just
      // not toward the money.
      count: rows.filter((r) => r.status !== 'cancelled').length,
      pending: rows.filter(isPending).length,
      // What a pending sale waits on: you (a code or payee details for
      // the market), or the name moving to the buyer.
      waiting: {
        authCode: rows.filter((r) => r.step === 'auth_code').length,
        payee: rows.filter((r) => r.step === 'payee_details').length,
        market: rows.filter((r) => r.step === 'transfer').length,
        held: rows.filter((r) => r.awaitingTransfer).length,
      },
      // A pending sale's price, finished or not.
      value: converted
        .filter((r) => r.price !== null)
        .reduce((n, r) => n + Number(r.price), 0),
      // What you'd be paid: each net (price less fees), where the fees
      // are known; how many aren't.
      expected: converted.reduce(
        (e, r) => {
          if (r.price === null) return e;
          const net =
            r.net ??
            (r.fees === null ? null : Number(r.price) - Number(r.fees));
          return net === null
            ? { ...e, unknown: e.unknown + 1 }
            : { ...e, net: e.net + Number(net), known: e.known + 1 };
        },
        { net: 0, known: 0, unknown: 0 },
      ),
    };
  }, [rows, currency, fx]);
  const c = currency;
  const dash = '—';
  // A card's amount, whole, and its exact amount for the hover.
  const whole = (amount: string | null) => money(amount, c, true) ?? dash;
  const exact = (amount: string | null) => money(amount, c) ?? undefined;
  // Fees over what the buyers paid for the sales with both known.
  const feeTotal = t.feesCount ? Number(t.fees) : 0;
  const feeShare =
    t.netCount && feeTotal
      ? Math.round((feeTotal / (feeTotal + Number(t.net))) * 100)
      : null;

  return (
    <StatCardRow
      fifthAt={pendingView ? undefined : 2}
      note={
        <>
          Totals for the filtered data below, in {c}.
          {!pendingView &&
            t.sold > 0 &&
            ` Of ${t.sold} completed sales in these totals, gross covers ${t.grossCount}, net ${t.netCount}, profit ${t.profitCount} and ROI ${t.roiCount}. Profit excludes holding costs and does not confirm payment.`}
          {t.converted > 0 &&
            ` ${plural(t.converted, 'sale')} in ${t.convertedFrom.join(', ')} converted at ${
              t.converted === 1 ? 'its' : 'each'
            } month’s average (ECB)${t.provisional ? ', or a recent rate until it’s out' : ''}.`}
          {t.leftOut.length > 0 &&
            ` ${t.leftOut
              .map((o) => `${plural(o.count, 'sale')} in ${o.currency}`)
              .join(', ')} left out: DomBot can’t convert ${
              t.leftOut.length === 1 ? 'it' : 'them'
            }.`}
        </>
      }
    >
      <StatCard
        size="sm"
        icon={pendingView ? Clock : Receipt}
        accentClass="text-violet-400"
        label={
          pendingView
            ? metric(
                'Pending sales',
                'Sales in progress or still awaiting transfer to the buyer.',
              )
            : metric(
                'Sales',
                'Completed and pending sales in this view. Cancelled sales are excluded.',
              )
        }
        // Finished and under way; cancelled ones aren't sales.
        value={[
          {
            value: count.toLocaleString(),
            unit:
              !pendingView && pending > 0 ? `${pending} pending` : undefined,
          },
        ]}
      />
      {!pendingView && (
        <StatCard
          size="sm"
          icon={CircleDollarSign}
          accentClass="text-sky-400"
          label={metric(
            'Gross',
            'Full prices of completed sales before fees, including any unpaid installments.',
          )}
          title={t.grossCount ? exact(t.gross) : undefined}
          value={[
            {
              value: t.grossCount ? whole(t.gross) : dash,
              // With Fees beside it (from 1200px), the average; without,
              // the fees, so four cards still show them.
              unit: (
                <>
                  {t.feesCount ? (
                    <span className="wide:hidden">
                      {compact(feeTotal, c)} fees
                    </span>
                  ) : null}
                  {t.average ? (
                    <span className={cn(t.feesCount ? 'max-wide:hidden' : '')}>
                      {compact(Number(t.average), c)} avg
                    </span>
                  ) : null}
                </>
              ),
            },
          ]}
        />
      )}
      {pendingView && (
        <StatCard
          size="sm"
          icon={TriangleAlert}
          accentClass="text-amber-400"
          label={metric(
            'Needs action',
            'Sales waiting for an authorization code or payee details from you.',
          )}
          // An auth code or payee details for the market.
          value={(waiting.authCode + waiting.payee).toLocaleString()}
        />
      )}
      {pendingView && (
        <StatCard
          size="sm"
          icon={ArrowRightLeft}
          accentClass="text-sky-400"
          label={metric(
            'Awaiting transfer',
            'Sales waiting for the market to transfer the name or for the buyer to take it from your account.',
          )}
          // At the market, or a name still in your account.
          value={(waiting.market + waiting.held).toLocaleString()}
        />
      )}
      {pendingView && (
        // Gross counts finished sales; most pending ones aren't yet.
        <StatCard
          size="sm"
          icon={Gem}
          accentClass="text-sky-400"
          label={metric(
            'Pending value',
            'Full prices of pending sales with a known price, before fees.',
          )}
          value={value && c ? whole(value.toFixed(2)) : dash}
          title={value && c ? exact(value.toFixed(2)) : undefined}
        />
      )}
      {!pendingView && (
        <StatCard
          size="sm"
          icon={Wallet}
          accentClass="text-brand-400"
          label={metric(
            'Net',
            'Market net or completed sale price minus fees. May include estimates and does not confirm payment.',
          )}
          title={t.netCount ? exact(t.net) : undefined}
          value={[
            {
              value: t.netCount ? whole(t.net) : dash,
              // What the buyers paid that you kept.
              unit:
                feeShare === null ? undefined : `${100 - feeShare}% of price`,
            },
          ]}
        />
      )}
      {!pendingView && (
        <StatCard
          size="sm"
          icon={TrendingUp}
          accentClass="text-rose-400"
          label={metric(
            'Profit',
            'Net minus acquisition cost for completed sales, before renewals and other holding costs. ROI divides total profit by total acquisition cost for sales with positive cost and known net.',
          )}
          title={t.profitCount ? exact(t.profit) : undefined}
          value={[
            {
              value: t.profitCount ? whole(t.profit) : dash,
              unit:
                t.profitCount && t.roi !== null
                  ? `${Math.round(t.roi * 100).toLocaleString()}% ROI`
                  : undefined,
            },
          ]}
        />
      )}
      {/* The fifth card, from 1200px, between Gross and Net (fifthAt). */}
      {!pendingView && (
        <StatCard
          size="sm"
          icon={Coins}
          accentClass="text-amber-400"
          label={metric(
            'Fees',
            'Recorded fees or market commissions on completed sales, including estimates marked with an asterisk.',
          )}
          title={t.feesCount ? exact(t.fees) : undefined}
          value={[
            {
              value: t.feesCount ? whole(t.fees) : dash,
              unit:
                t.feesCount < t.sold
                  ? `${t.sold - t.feesCount} missing`
                  : feeShare === null
                    ? undefined
                    : `${feeShare}% of price`,
            },
          ]}
        />
      )}
      {pendingView && (
        <StatCard
          size="sm"
          icon={Wallet}
          accentClass="text-brand-400"
          label={metric(
            'Expected net',
            'Market net or pending price minus fees, where available. Payment may still be outstanding.',
          )}
          title={expected.known ? exact(expected.net.toFixed(2)) : undefined}
          value={[
            {
              // Blank, not 0, when no pending sale's net is known.
              value: expected.known ? whole(expected.net.toFixed(2)) : dash,
              unit: expected.unknown
                ? `${expected.unknown} without fees`
                : undefined,
            },
          ]}
        />
      )}
    </StatCardRow>
  );
}
