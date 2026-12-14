import {
  SEARCH_DATA_FLAG,
  searchesOf,
  type MarketListing,
  type MarketSale,
  type MarketStatsDay,
} from '../../../shared/markets';
import { localDay } from '../../../shared/domain-events';
import { toAscii } from '../../../shared/domain-name';
import { namesSelling } from '../../../shared/ownership';
import { broadcastPortfolioChanged } from '../../events';
import {
  MARKET_LISTINGS_NAMESPACE,
  MARKET_SALES_NAMESPACE,
  MARKET_STATS_NAMESPACE,
} from '../../storage/names';
import { Namespace } from '../../storage/namespace';
import { listEvents } from '../domain-events';
import { provideSellingNames } from '../domain-history';
import { getCachedPortfolio } from '../registrars';
import { errorSummary } from '../error-summary';
import {
  activeMarketAccounts,
  getMarketSyncState,
  listMarketAccounts,
  marketAccount,
  marketAdapter,
  onMarketAccountRemoved,
  setMarketSyncState,
  setMarketVerification,
} from './accounts';
import {
  answerRemovalsOfSales,
  dropSaleEvents,
  recordSaleEvents,
  saleKey,
} from './sale-events';
import {
  dropAccountTraffic,
  snapshotSearches,
  syncDomainTraffic,
} from './traffic';

// Market sync (docs/markets.md, "Sync"): each enabled account's listings,
// sales and account stats, read through its adapter into storage that is
// the same shape for every market.
//
// Listings are a cache, keyed `${accountId}:${name}` like the registrar
// caches, so a 10,000-name portfolio is 10,000 small rows rather than one
// huge one. Sales and stats are kept: they're history.

const listings = new Namespace<MarketListing>(MARKET_LISTINGS_NAMESPACE, {
  cache: true,
});
const sales = new Namespace<MarketSale>(MARKET_SALES_NAMESPACE);
/** One row per account: its daily stats by date. */
const stats = new Namespace<Record<string, MarketStatsDay>>(
  MARKET_STATS_NAMESPACE,
);

onMarketAccountRemoved((accountId) => {
  for (const key of Object.keys(listings.all())) {
    if (key.startsWith(`${accountId}:`)) void listings.delete(key);
  }
  void stats.delete(accountId);
  dropAccountTraffic(accountId);
});

/** A sale is re-read for this long after it sold, while its status moves. */
const SALES_OVERLAP_DAYS = 45;
/** Stats read on an account's first sync, then on later ones. */
const FIRST_STATS_DAYS = 365;
const LATER_STATS_DAYS = 7;
/** Sales under way read one by one per sync, for whether the market has
 *  the auth code (its list doesn't say). */
const UNDER_WAY_READS = 20;
/** How long a listing the market is still checking stays pending. */
const PENDING_KEEP_DAYS = 7;
const UNCONFIRMED_NOTE = 'Not listed after a week';
const VERIFYING_NOTE = 'Waiting on ownership checks';
const SALES_HISTORY_NOTE = 'Sales history';

// A name that leaves an account during a sale under way is the buyer
// taking it: registrar sync writes that removal answered, not for review.
provideSellingNames(() => namesSelling(listEvents(), marketSales()));

const enabledIds = () => new Set(activeMarketAccounts().map((a) => a.id));

/** Synced listings of enabled accounts. */
export function marketListings(): MarketListing[] {
  const ids = enabledIds();
  return Object.values(listings.all()).filter((l) => ids.has(l.accountId));
}

/**
 * A name DomBot listed for sale that the market lists but not for sale yet
 * is still being checked (Sedo verifies ownership of every new name, through
 * the registry or a TXT record, on its site). It stays pending, and keeps
 * the for-sale choice it was listed with, so the next sync or write still
 * knows to hold it, until the market puts it up for sale.
 */
export function holdPending(
  cached: MarketListing | undefined,
  next: MarketListing,
): MarketListing {
  if (cached?.status !== 'pending' || !cached.forSale || next.forSale) {
    return next;
  }
  return {
    ...next,
    status: 'pending',
    forSale: true,
    listedAt: next.listedAt ?? cached.listedAt,
  };
}

/** The stored listing for a name on an account, if any. */
export function cachedListing(
  accountId: string,
  name: string,
): MarketListing | undefined {
  return listings.get(`${accountId}:${name}`);
}

/** Store listings a write returned, so the table shows them before a sync. */
export function putMarketListings(
  accountId: string,
  saved: readonly MarketListing[],
): void {
  if (saved.length) {
    void listings.setMany(saved.map((l) => [`${accountId}:${l.name}`, l]));
  }
}

/**
 * Re-read these names' listings on every enabled account (Refresh on
 * Domains), so a change made on the market's site shows without a full
 * sync. A name the market lists is stored fresh; a stored one it no longer
 * lists is dropped, unless it's a pending listing the market is still
 * checking (Sedo leaves those out until it adds them). Atom reads one name
 * per call, so there only the names it already lists are re-read. An
 * account that fails keeps its rows; its label comes back in `failed`.
 */
export async function refreshMarketListings(
  names: readonly string[],
): Promise<{ failed: string[] }> {
  const failed: string[] = [];
  const keys = [...new Set(names.map((n) => toAscii(n)))];
  for (const account of activeMarketAccounts()) {
    const prefix = `${account.id}:`;
    const adapter = marketAdapter(account.id);
    const caps = adapter.capabilities;
    const ask =
      caps.writeBatch > 1
        ? keys
        : keys.filter((name) => listings.get(prefix + name));
    if (ask.length === 0) continue;
    let read: MarketListing[];
    try {
      read = await adapter.getListings(ask);
    } catch (err) {
      console.error('[markets] refreshing listings failed', err);
      failed.push(account.label);
      continue;
    }
    const fresh = new Map(read.map((l) => [prefix + l.name, l]));
    for (const name of ask) {
      const key = prefix + name;
      const row = listings.get(key);
      if (!row || fresh.has(key)) continue;
      if (caps.asyncInsert && row.status === 'pending') continue;
      void listings.delete(key);
    }
    if (caps.asyncInsert) {
      for (const [key, row] of fresh)
        fresh.set(key, holdPending(listings.get(key), row));
    }
    void listings.setMany([...fresh]);
  }
  broadcastPortfolioChanged();
  return { failed };
}

/** Drop listings a market confirmed it delisted. */
export function dropMarketListings(
  accountId: string,
  names: readonly string[],
): void {
  for (const name of names) void listings.delete(`${accountId}:${name}`);
}

/**
 * A sale under its name's key. Some markets send a name in capitals
 * (`EXAMPLE.COM`); everything that looks a sale up goes by `toAscii`, and
 * the capitalization DomBot shows is yours, not the market's. A record an
 * older build stored in the market's spelling reads the same way.
 */
function keyedSale(sale: MarketSale): MarketSale {
  const name = toAscii(sale.name);
  return name === sale.name ? sale : { ...sale, name };
}

/** One stored sale by account and id. */
export function marketSale(
  accountId: string,
  saleId: string,
): MarketSale | undefined {
  const sale = sales.get(`${accountId}:${saleId}`);
  return sale && keyedSale(sale);
}

/** Store a sale read back after a write, so it shows before a sync. */
export function putMarketSale(sale: MarketSale): void {
  void sales.set(saleKey(sale), keyedSale(sale));
}

/** Every stored sale record, each under its name's key. */
function storedSales(): MarketSale[] {
  return Object.values(sales.all()).map(keyedSale);
}

/** Every recorded sale, newest first, whichever account sold it. */
export function marketSales(): MarketSale[] {
  return storedSales()
    .filter(isShownSale)
    .sort((a, b) => (b.soldOn ?? '').localeCompare(a.soldOn ?? ''));
}

/**
 * Whether a sale record counts as a sale. Afternic's sales list includes the
 * account's purchases, and they look like a completed Buy Now sale with no
 * payout date, which a sale of Afternic's always has (docs/afternic-api-issues.md,
 * issue 1). Leases, sales still under way, and cancelled ones have no payout
 * date either and are kept. Other markets' lists are sales only: SellerHub's
 * sold report never has a payout date, Buy Now or not.
 */
export function isShownSale(sale: MarketSale): boolean {
  return !(
    sale.market === 'afternic' &&
    sale.status === 'completed' &&
    sale.kind === 'buy_now' &&
    !sale.paidOutOn
  );
}

/** An account's stored daily stats, oldest first. */
export function marketAccountStats(accountId: string): MarketStatsDay[] {
  return Object.values(stats.get(accountId) ?? {}).sort((a, b) =>
    a.date.localeCompare(b.date),
  );
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function accountSales(accountId: string): MarketSale[] {
  return storedSales().filter((s) => s.accountId === accountId);
}

/** Names a connected registrar account holds now, per the cached portfolio. */
function heldNames(): Set<string> {
  return new Set(
    (getCachedPortfolio()?.domains ?? []).map((d) =>
      d.domainName.toLowerCase(),
    ),
  );
}

/** Syncs under way, by account id. */
const inFlight = new Map<string, Promise<void>>();

/**
 * Sync one market account. Never throws: a failure is recorded on the
 * account (and shown on its card), keeping what the last sync found. A sync
 * already under way for the account (auto-sync, Sync now, its card) is
 * joined rather than run again alongside it.
 */
export function syncMarketAccount(accountId: string): Promise<void> {
  const running = inFlight.get(accountId);
  if (running) return running;
  const sync = runMarketSync(accountId).finally(() =>
    inFlight.delete(accountId),
  );
  inFlight.set(accountId, sync);
  return sync;
}

async function runMarketSync(accountId: string): Promise<void> {
  const account = marketAccount(accountId);
  const previous = getMarketSyncState(accountId);
  // Notes that earlier versions wrote at connect time and that the card now
  // shows another way (a status flag, the market's help text).
  const notes = (previous?.notes ?? []).filter(
    (n) =>
      !n.startsWith('No search data on this account') &&
      !n.startsWith('Dynadot API price level') &&
      !n.startsWith('Sedo’s API has no sales'),
  );
  let status = previous?.status ?? [];
  // How far back the sales history has been read: kept even when the sync
  // fails partway, so the next one carries on from there.
  let salesRead = previous?.salesRead;
  try {
    const adapter = marketAdapter(accountId);
    const caps = adapter.capabilities;

    // Listings: replace the account's rows, unless the read may be torn, in
    // which case add and update only, so no name is dropped by mistake.
    const read = await adapter.allListings();
    const prefix = `${accountId}:`;
    const fresh = new Map(read.listings.map((l) => [prefix + l.name, l]));
    // A market that won't take a listing until it has verified the name
    // (Dynadot, for names held elsewhere): DomBot's pending listings go out
    // now for the names it has verified since, and stay pending otherwise.
    let verifying = 0;
    if (adapter.listVerified) {
      const waiting = Object.entries(listings.all())
        .filter(
          ([key, row]) =>
            key.startsWith(prefix) &&
            !fresh.has(key) &&
            row.status === 'pending' &&
            row.forSale,
        )
        .map(([, row]) => row);
      if (waiting.length) {
        const byName = new Map(waiting.map((row) => [row.name, row]));
        for (const r of await adapter.listVerified(waiting)) {
          // A check that failed (a network error, say) keeps DomBot's row
          // as it is; only a name off the market's list (NOT_FOUND) is let
          // go, to the clean-up below.
          const row = r.ok
            ? r.saved
            : r.error?.code === 'NOT_FOUND'
              ? null
              : (byName.get(r.name) ?? null);
          if (!row) continue;
          fresh.set(prefix + r.name, row);
          if (row.status === 'pending') verifying++;
        }
      }
    }
    // A market that checks new listings before adding them (Sedo) leaves
    // them out of its list meanwhile: keep DomBot's pending row for a while,
    // then drop it and say so, since the market may have refused it.
    let unconfirmed = 0;
    if (read.complete) {
      for (const [key, row] of Object.entries(listings.all())) {
        if (!key.startsWith(prefix) || fresh.has(key)) continue;
        if (caps.asyncInsert && row.status === 'pending') {
          const since = Date.parse(row.listedAt ?? '') || 0;
          if (Date.now() - since < PENDING_KEEP_DAYS * 86_400_000) continue;
          unconfirmed++;
        }
        void listings.delete(key);
      }
    }
    // Names still in the market's ownership check stay pending.
    if (caps.asyncInsert) {
      for (const [key, row] of fresh) {
        const held = holdPending(listings.get(key), row);
        if (held !== row) {
          fresh.set(key, held);
          verifying++;
        }
      }
    }
    void listings.setMany([...fresh]);

    // A market whose API gives the account's verification value (Dynadot)
    // keeps it current, so there's nothing to paste. A failed read keeps
    // what's saved.
    if (adapter.verificationId) {
      const id = await adapter.verificationId().catch(() => null);
      if (id && id !== account.verificationId) {
        await setMarketVerification(accountId, id);
      }
    }

    // Sales: all of history the first time, then a window back from the
    // newest, since a recent sale's status keeps moving.
    let historyNote: string | null = null;
    if (caps.sales && adapter.allSales) {
      const allSales = adapter.allSales.bind(adapter);
      // A list that doesn't say whether the market has a sale's auth code
      // keeps what an earlier read of the sale found.
      const store = (read: MarketSale[]) =>
        void sales.setMany(
          read.map((s) => {
            const key = `${accountId}:${s.id}`;
            const sent = s.authCodeSent ?? sales.get(key)?.authCodeSent ?? null;
            return [key, keyedSale({ ...s, authCodeSent: sent })];
          }),
        );
      const known = accountSales(accountId);
      const newest = known
        .map((s) => s.soldOn ?? '')
        .sort()
        .at(-1);
      const since = newest
        ? new Date(Date.parse(newest) - SALES_OVERLAP_DAYS * 86_400_000)
            .toISOString()
            .slice(0, 10)
        : undefined;
      const start = adapter.salesHistoryFrom;
      if (!start) {
        store(await allSales(since));
      } else {
        // A market that filters by date gets its history a year at a time,
        // newest first: a big seller's whole history in one ask can outlast
        // the timeout. Each year is kept as it lands, and a year that fails
        // pauses the history (a note, not a failed sync) for the next sync
        // to carry on from. An account synced before this read its whole
        // history in one go.
        const today = new Date().toISOString().slice(0, 10);
        salesRead ??= newest ? { from: start, to: newest } : undefined;
        if (salesRead) {
          store(await allSales(since ?? salesRead.to));
          salesRead = { ...salesRead, to: today };
        }
        try {
          while (!salesRead || salesRead.from > start) {
            const year = salesRead
              ? Number(salesRead.from.slice(0, 4)) - 1
              : Number(today.slice(0, 4));
            const from = `${year}-01-01` > start ? `${year}-01-01` : start;
            store(await allSales(from, salesRead?.from));
            salesRead = { from, to: salesRead?.to ?? today };
          }
        } catch (err) {
          const why = errorMessage(err).replace(/\.$/, '');
          historyNote = salesRead
            ? `${SALES_HISTORY_NOTE} read back to ${salesRead.from.slice(0, 4)}, then paused: ${why}. The next sync carries on.`
            : `${SALES_HISTORY_NOTE} paused: ${why}. The next sync carries on.`;
        }
      }
      // Only a market's single sale says whether it has the auth code, so
      // sales under way are read one by one until it does. One that fails
      // keeps what was stored.
      if (caps.saleAuthCode && adapter.getSale) {
        const underWay = accountSales(accountId)
          .filter(
            (s) =>
              (s.status === 'in_progress' || s.status === 'unknown') &&
              (s.authCodeSent !== true || s.action === 'auth_code'),
          )
          .slice(0, UNDER_WAY_READS);
        for (const s of underWay) {
          try {
            const fresh = await adapter.getSale(s.id);
            if (fresh) void sales.set(saleKey(fresh), keyedSale(fresh));
          } catch (err) {
            console.error('[markets] reading a sale under way failed', err);
          }
        }
      }
      // The same sale kept from an account since removed (the account was
      // reconnected under a new id) is this one now: drop the old record so
      // it isn't counted twice. Every sale this account has is compared, not
      // just this read, which after the first sync only goes back a window.
      const live = new Set(listMarketAccounts().map((a) => a.id));
      const mine = new Set(
        accountSales(accountId).map((s) => `${s.market}:${s.name}:${s.id}`),
      );
      for (const [key, s] of Object.entries(sales.all())) {
        if (
          !live.has(s.accountId) &&
          mine.has(`${s.market}:${toAscii(s.name)}:${s.id}`)
        ) {
          void sales.delete(key);
        }
      }
      const all = accountSales(accountId);
      // Undo sold events written before the payout rule existed.
      dropSaleEvents(all.filter((s) => !isShownSale(s)).map(saleKey));
      recordSaleEvents(all.filter(isShownSale), heldNames(), localDay(), {
        liveAccounts: live,
      });
      answerRemovalsOfSales(namesSelling(listEvents(), marketSales()));
    }

    if (caps.accountStats && adapter.accountStats) {
      const kept = stats.get(accountId) ?? {};
      const days = await adapter.accountStats(
        Object.keys(kept).length ? LATER_STATS_DAYS : FIRST_STATS_DAYS,
      );
      for (const d of days) kept[d.date] = d;
      void stats.set(accountId, kept);
    }

    // Search counts come only to Discount Domain Club Domain Pro members, so
    // the listings say whether the account is one.
    if (caps.searchCounts && read.listings.length) {
      status = [
        ...status.filter((f) => f.label !== SEARCH_DATA_FLAG),
        {
          label: SEARCH_DATA_FLAG,
          on: read.listings.some((l) => searchesOf(l) != null),
        },
      ];
    }

    // Last, and in a slice: per-name traffic is the slow part.
    snapshotSearches(accountId, read.listings);
    let trafficNote: string | null = null;
    if (caps.domainStats) {
      const t = await syncDomainTraffic(adapter, read.listings);
      if (t.error) {
        trafficNote = `Per-domain traffic paused after ${t.fetched} names: ${t.error}. The next sync carries on.`;
      }
    }

    const kept = notes.filter(
      (n) =>
        !n.startsWith('Per-domain traffic') &&
        !n.startsWith(SALES_HISTORY_NOTE) &&
        !n.startsWith(VERIFYING_NOTE) &&
        !(unconfirmed && n.startsWith(UNCONFIRMED_NOTE)),
    );
    if (historyNote) kept.push(historyNote);
    if (trafficNote) kept.push(trafficNote);
    if (unconfirmed) {
      kept.push(
        `${UNCONFIRMED_NOTE}: ${unconfirmed} ${unconfirmed === 1 ? 'name' : 'names'} DomBot sent never showed up. The market may have refused ${unconfirmed === 1 ? 'it' : 'them'}; check the account's email.`,
      );
    }
    if (verifying) {
      kept.push(
        `${VERIFYING_NOTE}: ${verifying} ${verifying === 1 ? 'name' : 'names'} DomBot listed ${verifying === 1 ? "isn't" : "aren't"} for sale yet while the market checks that you own ${verifying === 1 ? 'it' : 'them'}. Finish the verification on the market's site (through the registry, or a TXT record it gives you).`,
      );
    }
    setMarketSyncState(accountId, {
      at: Date.now(),
      lastError: null,
      listings: read.listings.length,
      sales: accountSales(accountId).filter(isShownSale).length,
      incomplete: !read.complete,
      notes: kept,
      status,
      ...(salesRead ? { salesRead } : {}),
    });
  } catch (error) {
    // The card shows the message; the log keeps the code, status and
    // request id support asks for.
    console.error(
      `[markets] ${account.market} "${account.label}" sync failed: ${errorSummary(error)}`,
    );
    setMarketSyncState(accountId, {
      at: Date.now(),
      lastError: `${account.label}: ${errorMessage(error)}`,
      listings: previous?.listings ?? 0,
      sales: previous?.sales ?? 0,
      incomplete: previous?.incomplete ?? false,
      notes,
      status,
      ...(salesRead ? { salesRead } : {}),
    });
  }
  broadcastPortfolioChanged();
}

/**
 * Sync every enabled market account, one at a time (each market's rate
 * limit is per account anyway). With `ifOlderThanMs`, skips accounts synced
 * more recently than that.
 */
export async function syncMarkets(ifOlderThanMs?: number): Promise<number> {
  let ran = 0;
  for (const account of activeMarketAccounts()) {
    const at = getMarketSyncState(account.id)?.at ?? 0;
    if (ifOlderThanMs !== undefined && Date.now() - at < ifOlderThanMs) {
      continue;
    }
    await syncMarketAccount(account.id);
    ran++;
  }
  return ran;
}
