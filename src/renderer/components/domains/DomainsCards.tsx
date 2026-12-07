import { useMemo } from 'react';
import {
  Archive,
  ArrowUpDown,
  Briefcase,
  CalendarClock,
  CalendarX,
  ChartLine,
  Globe,
  Receipt,
  RotateCw,
  Tag,
  Trash2,
  TriangleAlert,
} from 'lucide-react';
import { toAscii } from '../../../shared/domain-name';
import type { ArchiveLabel } from '../../../shared/ownership';
import type { Domain, ListPrice, RenewalPricing } from '../../../shared/ipc';
import {
  marketState,
  priceComparison,
  type MarketStateChoice,
  type PriceComparison,
} from '../../../shared/market-filter';
import type {
  DomainTrafficTotals,
  MarketListing,
} from '../../../shared/markets';
import type { ExchangeRates } from '../../../shared/exchange-rates';
import { autoRenewChoice } from '../../lib/auto-renew';
import { compactMoney, summarize } from '../../lib/renewals';
import { formatMoneyNumber, type NumberFormatId } from '../../../shared/money';
import { StatCard, StatCardRow } from '../StatCard';
import { ListingTrafficHistoryDialog } from './ListingTrafficHistoryDialog';
import { TagOffIcon } from '../icons/TagOffIcon';

// The cards above the Domains table (docs/markets.md, "Domains table and
// actions"): up to five per view (fewer without a market account), most
// useful first, adding up the names the table shows, so a filter (a TLD, a
// folder, one market) shows that slice. A card that matches a filter
// sets it.

export type DomainsView = 'owned' | 'listings' | 'archive';

const pct = (n: number, of: number) =>
  of ? `${Math.round((n / of) * 100)}%` : '—';
const plural = (n: number, word: string) =>
  `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;

export interface DomainsCardActions {
  /** Expiring within 30 days, not renewing on their own (auto-renew off
   * or unknown). */
  onExpiring: () => void;
  /** Auto-renew on. */
  onAutoRenew: () => void;
  /** The Markets filter set to these states (in the markets in play). */
  onMarketStates: (states: MarketStateChoice[]) => void;
  /** The Markets filter set to listings priced apart from your BIN. */
  onPriceComparisons: (comparisons: PriceComparison[]) => void;
  /** Owned's Listed card: the Listings view. */
  onListings: () => void;
  onArchiveStatus: (labels: ArchiveLabel[]) => void;
}

const NO_STATES: readonly MarketStateChoice[] = [];

export function DomainsCards({
  view,
  rows,
  listings,
  markets,
  states: statusFilter = NO_STATES,
  listPrices,
  traffic,
  expiresWithin,
  archiveLabelOf,
  pricing,
  currency,
  numberFormat,
  fx,
  actions,
}: {
  view: DomainsView;
  /** The table's rows, as filtered. */
  rows: readonly Domain[];
  listings: Record<string, MarketListing[]>;
  /** The markets in play: the Markets filter's, else every connected one;
   * none without a market account. */
  markets: readonly string[];
  /** The Markets filter's Status. Discrepancies compares only the listings
   * in it, as the filter does when the card is clicked. */
  states?: readonly MarketStateChoice[];
  listPrices: Record<string, ListPrice>;
  /** Each name's market views and leads (30 and 365 days), where fetched. */
  traffic: Record<string, DomainTrafficTotals>;
  /** Whether a name expires within 30 days (and hasn't yet). */
  expiresWithin: (d: Domain) => boolean;
  archiveLabelOf: (d: Domain) => ArchiveLabel | null;
  /** Each name's renewal price, for what the auto-renewing ones cost a
   * year in your currency. */
  pricing: Record<string, RenewalPricing>;
  /** Your currency. */
  currency: string;
  numberFormat: NumberFormatId;
  fx: ExchangeRates;
  actions: DomainsCardActions;
}) {
  const cards = useMemo(() => {
    const listingsOf = (d: Domain) =>
      (listings[toAscii(d.domainName)] ?? []).filter((l) =>
        markets.includes(l.market),
      );
    const statesOf = (d: Domain) => listingsOf(d).map(marketState);
    // The Status's listing states; Discrepancies compares only those.
    const picked = statusFilter.filter((s) => s !== 'none');
    if (view === 'archive') {
      const n: Record<ArchiveLabel, number> = {
        sold: 0,
        deleted: 0,
        expired: 0,
        dropped: 0,
        removed: 0,
      };
      // Names you no longer have that a market still shows: to take down.
      let stillListed = 0;
      for (const d of rows) {
        const label = archiveLabelOf(d);
        if (label) n[label] += 1;
        const states = statesOf(d);
        if (states.includes('active') || states.includes('pending'))
          stillListed += 1;
      }
      return { view, ...n, stillListed };
    }
    if (view === 'listings') {
      let listed = 0;
      let unlisted = 0;
      let pending = 0;
      let rejected = 0;
      let inactive = 0;
      let above = 0;
      let below = 0;
      let issues = 0;
      let apart = 0;
      // Listed names with a BIN price; views and leads over 30 days.
      let listedPriced = 0;
      let views = 0;
      let leads = 0;
      const countedTraffic = new Set<string>();
      for (const d of rows) {
        const states = statesOf(d);
        const key = toAscii(d.domainName);
        if (states.includes('active')) {
          listed += 1;
          if (listPrices[key]?.amount != null) listedPriced += 1;
        }
        const tr = traffic[key];
        if (tr && !countedTraffic.has(key)) {
          countedTraffic.add(key);
          views += tr.views30;
          leads += tr.leads30;
        }
        if (!states.some(Boolean)) unlisted += 1;
        if (states.includes('pending')) pending += 1;
        if (states.includes('rejected')) rejected += 1;
        if (states.includes('inactive')) inactive += 1;
        // A name counts once in a headline, however many markets flag it.
        if (states.includes('rejected') || states.includes('inactive'))
          issues += 1;
        const mine = listPrices[toAscii(d.domainName)];
        const prices = listingsOf(d)
          .filter((l) => {
            const state = marketState(l);
            return !picked.length || (!!state && picked.includes(state));
          })
          .map((l) => priceComparison(l, mine));
        if (prices.includes('above')) above += 1;
        if (prices.includes('below')) below += 1;
        if (prices.includes('above') || prices.includes('below')) apart += 1;
      }
      return {
        view,
        listed,
        unlisted,
        pending,
        rejected,
        inactive,
        above,
        below,
        issues,
        apart,
        listedPriced,
        views,
        leads,
        withTraffic: countedTraffic.size > 0,
      };
    }
    let expiring = 0;
    let autoRenewing = 0;
    let listed = 0;
    const registrars = new Set<string>();
    for (const d of rows) {
      // Expiring and not renewing on its own (auto-renew off, or unknown
      // for a name you added): one auto-renew takes care of isn't a worry.
      const renew = autoRenewChoice(d);
      if (renew !== 'on' && expiresWithin(d)) expiring += 1;
      if (renew === 'on') autoRenewing += 1;
      if (statesOf(d).includes('active')) listed += 1;
      if (d.source !== 'imported' && d.registrar) registrars.add(d.registrar);
    }
    return {
      view,
      expiring,
      autoRenewing,
      listed,
      registrars: registrars.size,
    };
  }, [
    view,
    statusFilter,
    rows,
    listings,
    markets,
    listPrices,
    traffic,
    expiresWithin,
    archiveLabelOf,
  ]);

  const marketsOn = markets.length > 0;
  const total = rows.length;
  // What the auto-renewing names cost a year, in your currency.
  const autoRenewCost = useMemo(
    () =>
      summarize(
        rows.filter((d) => autoRenewChoice(d) === 'on'),
        pricing,
        currency,
        fx,
      ),
    [rows, pricing, currency, fx],
  );
  // What the names' Buy Now prices add up to, in your currency: each name's
  // highest live Buy Now price across the markets in play (amounts in
  // another currency converted at the day's rate, to compare and to add).
  // Without a market account, DomBot's own asking prices.
  const bin = useMemo(
    () =>
      binTotal(rows, {
        listings: marketsOn ? listings : null,
        markets,
        listPrices,
        currency,
        fx,
      }),
    [rows, listings, markets, marketsOn, listPrices, currency, fx],
  );
  // The words beside a card's number, or none.
  const words = (...parts: (string | false)[]) =>
    parts.filter(Boolean).join(' · ') || undefined;

  // Every card is a label over a big number, with a few words beside it
  // where they help: two rows, so the label and number are bigger.
  if (cards.view === 'archive') {
    return (
      <StatCardRow>
        <StatCard
          size="sm"
          icon={Archive}
          accentClass="text-slate-400"
          label="Archived"
          value={total.toLocaleString()}
        />
        <StatCard
          size="sm"
          icon={Receipt}
          accentClass="text-violet-400"
          label="Sold"
          value={cards.sold.toLocaleString()}
          onClick={() => actions.onArchiveStatus(['sold'])}
        />
        <StatCard
          size="sm"
          icon={CalendarX}
          accentClass="text-amber-400"
          // Both are names you let go: one lapsed, one left early.
          label="Expired or dropped"
          value={(cards.expired + cards.dropped).toLocaleString()}
          onClick={() => actions.onArchiveStatus(['expired', 'dropped'])}
        />
        <StatCard
          size="sm"
          icon={Trash2}
          accentClass="text-rose-400"
          label="Deleted or removed"
          value={(cards.deleted + cards.removed).toLocaleString()}
          onClick={() => actions.onArchiveStatus(['deleted', 'removed'])}
        />
        {marketsOn && (
          <StatCard
            size="sm"
            icon={Tag}
            accentClass="text-sky-400"
            label="Still listed"
            value={cards.stillListed.toLocaleString()}
            onClick={() => actions.onMarketStates(['active', 'pending'])}
          />
        )}
      </StatCardRow>
    );
  }
  if (cards.view === 'listings') {
    return (
      <StatCardRow
        note={
          <>
            Totals for the filtered data below.{' '}
            <ListingTrafficHistoryDialog rows={rows} />
          </>
        }
      >
        <StatCard
          size="sm"
          icon={Tag}
          accentClass="text-brand-400"
          label="Listed"
          value={[
            {
              value: cards.listed.toLocaleString(),
              // Out of how many, as Expiring's "/30d".
              unit: `/${total.toLocaleString()}`,
              // Of those listed, how many have your BIN price.
              words: `${pct(cards.listedPriced, cards.listed)} BIN priced`,
            },
          ]}
          onClick={() => actions.onMarketStates(['active'])}
        />
        <StatCard
          size="sm"
          icon={TagOffIcon}
          accentClass="text-slate-400"
          label="Not listed"
          // Pending listings aren't live yet either.
          value={[
            {
              value: cards.unlisted.toLocaleString(),
              unit: words(!!cards.pending && `${cards.pending} pending`),
            },
          ]}
          onClick={() => actions.onMarketStates(['none'])}
        />
        <StatCard
          size="sm"
          icon={TriangleAlert}
          accentClass="text-rose-400"
          label="Issues"
          value={[
            {
              value: cards.issues.toLocaleString(),
              unit: words(
                !!cards.rejected && `${cards.rejected} rejected`,
                !!cards.inactive && `${cards.inactive} inactive`,
              ),
            },
          ]}
          onClick={() => actions.onMarketStates(['rejected', 'inactive'])}
        />
        <StatCard
          size="sm"
          icon={ArrowUpDown}
          accentClass="text-amber-400"
          label="Discrepancies"
          // A market's price apart from your BIN price.
          value={[
            {
              value: cards.apart.toLocaleString(),
              unit: words(
                !!cards.above && `${cards.above} above`,
                !!cards.below && `${cards.below} below`,
              ),
            },
          ]}
          onClick={() => actions.onPriceComparisons(['above', 'below'])}
        />
        <StatCard
          size="sm"
          icon={ChartLine}
          accentClass="text-sky-400"
          label="Views, 30 days"
          // Visits to the names' sale pages; leads only from Afternic.
          value={[
            {
              value: cards.withTraffic ? cards.views.toLocaleString() : '—',
              unit: cards.leads ? plural(cards.leads, 'lead') : undefined,
            },
          ]}
        />
      </StatCardRow>
    );
  }
  return (
    <StatCardRow>
      <StatCard
        size="sm"
        icon={Globe}
        accentClass="text-brand-400"
        label="Domains"
        value={[
          {
            value: total.toLocaleString(),
            unit: words(
              !!cards.registrars && plural(cards.registrars, 'registrar'),
            ),
          },
        ]}
      />
      <StatCard
        size="sm"
        icon={RotateCw}
        accentClass="text-violet-400"
        label="Auto-renew"
        // The share of the names shown that renew on their own, and what
        // those cost a year (the ones with a known price).
        value={[
          {
            value: pct(cards.autoRenewing, total),
            words: autoRenewCost.priced
              ? `${compactMoney(autoRenewCost.yearly, autoRenewCost.currency, currency, numberFormat)}/yr`
              : undefined,
          },
        ]}
        title={
          autoRenewCost.priced
            ? `${formatMoneyNumber(autoRenewCost.yearly, autoRenewCost.currency, currency, numberFormat)} a year`
            : undefined
        }
        onClick={actions.onAutoRenew}
      />
      <StatCard
        size="sm"
        icon={CalendarClock}
        accentClass="text-rose-400"
        label="Expiring, 30 days"
        // Off or unknown: either way, not renewing on its own.
        value={[
          { value: cards.expiring.toLocaleString(), words: 'auto-renew off' },
        ]}
        onClick={actions.onExpiring}
      />
      {marketsOn && (
        <StatCard
          size="sm"
          icon={Tag}
          accentClass="text-sky-400"
          label="For sale"
          // Not "/251": the page shows the total enough already.
          value={[
            {
              value: cards.listed.toLocaleString(),
              words: `${pct(cards.listed, total)} listed`,
            },
          ]}
          onClick={actions.onListings}
        />
      )}
      <StatCard
        size="sm"
        icon={Briefcase}
        accentClass="text-emerald-400"
        label="Total BIN"
        value={[
          {
            value: bin.count
              ? formatMoneyNumber(
                  bin.sum,
                  currency,
                  currency,
                  numberFormat,
                  true,
                )
              : '—',
            unit: bin.count
              ? `${compactMoney(bin.sum / bin.count, currency, currency, numberFormat)} avg`
              : undefined,
          },
        ]}
        title={
          (marketsOn
            ? `Each name's highest live Buy Now price across ${markets.length === 1 ? 'the market' : 'the markets'} shown, added up in ${currency}`
            : `Your asking prices added up, in ${currency}`) +
          (bin.leftOut
            ? `. ${bin.leftOut.toLocaleString()} ${bin.leftOut === 1 ? 'name is' : 'names are'} priced in a currency without a rate, and left out.`
            : '.')
        }
      />
    </StatCardRow>
  );
}

/**
 * The Total BIN card's sum, in `currency`: for each row, its highest live
 * Buy Now price on the given markets (with `listings`), else its DomBot
 * asking price. Prices in another currency are converted to compare and add;
 * a name with no price that converts is left out and counted in `leftOut`.
 */
export function binTotal(
  rows: readonly Domain[],
  {
    listings,
    markets,
    listPrices,
    currency,
    fx,
  }: {
    listings: Record<string, MarketListing[]> | null;
    markets: readonly string[];
    listPrices: Record<string, ListPrice>;
    currency: string;
    fx: Pick<ExchangeRates, 'convert'>;
  },
): { sum: number; count: number; leftOut: number } {
  let sum = 0;
  let count = 0;
  let leftOut = 0;
  for (const d of rows) {
    const key = toAscii(d.domainName);
    const prices = listings
      ? (listings[key] ?? []).flatMap((l) =>
          markets.includes(l.market) &&
          marketState(l) === 'active' &&
          l.buyNow &&
          l.price != null
            ? [{ amount: l.price, currency: l.currency }]
            : [],
        )
      : listPrices[key]?.amount != null
        ? [
            {
              amount: listPrices[key].amount!,
              currency: listPrices[key].currency,
            },
          ]
        : [];
    let best: number | null = null;
    for (const p of prices) {
      const value = fx.convert(p.amount, p.currency, currency)?.amount ?? null;
      if (value != null && (best === null || value > best)) best = value;
    }
    if (best !== null) {
      sum += best;
      count += 1;
    } else if (prices.length) {
      leftOut += 1;
    }
  }
  return { sum, count, leftOut };
}
