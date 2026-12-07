# Markets

How DomBot works with domain marketplaces: the shared model that Afternic,
Atom and Sedo map into, and what DomBot builds on it (storage, sync, Settings,
bulk writes, MCP). Each market's own API, quirks and client are in its plan:

- [afternic-api.md](afternic-api.md): client built
  (`src/core/markets/afternic/`), verified live.
- [atom-api.md](atom-api.md): client and adapter
  (`src/core/markets/atom/`, `src/core/services/markets/atom.ts`); reads
  and writes verified live.
- [sedo-api.md](sedo-api.md): client and adapter built
  (`src/core/markets/sedo/`, `src/core/services/markets/sedo.ts`), verified
  live (reads and writes).
- [dynadot-marketplace-api.md](dynadot-marketplace-api.md): reads built, on the
  Dynadot registrar account's key; sells names held at Dynadot and at
  other registrars.
- [sellerhub-api.md](sellerhub-api.md): Spaceship SellerHub, client and
  adapter built (`src/core/markets/spaceship/`,
  `src/core/services/markets/spaceship.ts`) on the Spaceship registrar
  account's key; reads verified live, writes not yet.

Atom's and Sedo's plans each proposed a first cut of shared types. This doc
replaces both; where they disagreed, the choice and the reason are below.

## Two layers

1. **A client per market** in `src/core/markets/<market>/`, speaking that API
   in its own types. Afternic's stays as built: whole-dollar numbers,
   Afternic's enums and names. Clients don't know about each other or about
   DomBot's storage.
2. **An adapter per market** in `src/core/services/markets/<market>.ts`,
   mapping its client into the shared types in `src/core/markets/types.ts`.
   Everything else in DomBot (storage, sync, the Domains table, Settings,
   bulk writes, MCP) sees only shared types and the market's capabilities,
   never a market's own shapes, and never `if (market === 'atom')`.

**The shared layer came before Afternic's DomBot work.** Stored records
(`market-*` namespaces, `sold` events) don't change once written without a
migration, and MCP tools are a public interface, so both started out
market-neutral. Sedo and Atom then each added a client, an adapter and some
capability flags.

## Shared types

`src/core/markets/types.ts`, abridged; the file is the reference.

```ts
type MarketId = 'afternic' | 'atom' | 'dynadot' | 'sedo';

/** Canonical decimal strings, as DomBot's ListPrice ("2500", "1479.09"). */
type Amount = string;

interface MarketListing {
  market: MarketId;
  accountId: string;
  /** toAscii(name). */
  name: string;
  /** Mixed case or Unicode form shown to buyers, when the market has one. */
  displayName: string | null;
  status: ListingStatus;
  /** The market's own word for it. */
  statusRaw: string;
  /** Shown to buyers at all (Afternic `!hidden`, Sedo `forsale`). */
  forSale: boolean;
  /** The listed price; null when there isn't one (offers only). */
  price: Amount | null;
  /** Buyers can buy outright at `price`; false: asking, offers welcome. */
  buyNow: boolean;
  minOffer: Amount | null;
  /** Lowest price auto-accepted; never shown to buyers. */
  floor: Amount | null;
  /** A temporary reduction (Atom: until Monday). */
  discount: { amount: Amount; until: string | null } | null;
  currency: CurrencyCode;
  leaseToOwn: { enabled: boolean; maxPayments: number | null } | null;
  /** A market's listing tier (Atom: standard, plus, premium, geo). */
  tier: string | null;
  listedAt: string | null;
  updatedAt: string | null;
  /** The rest, typed per market: AfternicExtra | AtomExtra | SedoExtra. */
  extra: MarketExtra;
}

type ListingStatus =
  | 'active' // live and for sale
  | 'pending' // accepted, not live yet (verification, review, async insert)
  | 'inactive' // listed but not live (Afternic INACTIVE, needs DNS, …)
  | 'rejected' // the market refused it (FAILED_COMPLIANCE, review rejected)
  | 'on_hold' // mid-sale or locked
  | 'sold'
  | 'unknown';

/** A change to one listing. Only the fields given are changed. */
interface MarketListingChange {
  name: string;
  price?: Amount | null;
  minOffer?: Amount | null;
  floor?: Amount | null;
  currency?: CurrencyCode;
  forSale?: boolean;
  leaseToOwn?: { enabled: boolean; maxPayments?: number };
  /** Per-market settings (Afternic lander, Atom category, …). */
  extra?: MarketExtraChange;
}

interface MarketWriteResult {
  name: string;
  ok: boolean;
  /** Accepted but not live yet. */
  pending: boolean;
  /** The listing as saved, when the market said or a read-back showed it. */
  saved: MarketListing | null;
  /** Fields the market saved differently from what was asked. */
  adjusted: { field: string; asked: unknown; saved: unknown }[];
  error: { code: string; message: string } | null;
}

interface MarketSale {
  market: MarketId;
  accountId: string;
  /** The market's transaction id; with market + account, the record's key. */
  id: string;
  name: string;
  /** YYYY-MM-DD, the day it sold: the `sold` event's date. */
  soldOn: string | null;
  status: 'in_progress' | 'completed' | 'cancelled' | 'unknown';
  statusRaw: string;
  kind: 'buy_now' | 'offer' | 'lease' | 'unknown';
  price: Amount;
  commission: Amount | null;
  /** Derived from the market's published rates when the API doesn't say. */
  commissionEstimated: boolean;
  net: Amount | null;
  currency: CurrencyCode;
  installments: {
    amount: Amount | null;
    paid: number;
    total: number;
    next: string | null;
  } | null;
  paidOutOn: string | null;
  /** What the seller has to do next, when the market says (auth code, …). */
  action: 'auth_code' | 'transfer' | 'payee_details' | 'payout' | null;
}

/** One day for one name, or for an account (name null). */
interface MarketStatsDay {
  market: MarketId;
  accountId: string;
  name: string | null;
  date: string; // YYYY-MM-DD
  views: number | null; // Afternic views, Sedo visitors, Atom views
  leads: number | null; // Afternic
  clicks: number | null; // Sedo parking
  earnings: Amount | null; // Sedo parking, in `currency`
  currency: CurrencyCode | null;
  shortlists: number | null; // Atom
  trackers: number | null; // Atom price trackers
  /** 'market': the market's daily figure; 'derived': DomBot's diff of
   *  two snapshots (Atom). */
  source: 'market' | 'derived';
}
```

Rolling counters that aren't daily (Afternic's GoDaddy searches 30/90/365d,
Atom's analytics counters, offer counts) ride on the listing's `extra`. Sync
keeps dated snapshots of them so trends show over time.

### Choices between the two first cuts

- **Money is decimal strings with a currency** (Sedo's cut), not whole-dollar
  numbers (Atom's): DomBot's asking price is already that, Sedo prices in
  EUR, USD or GBP with cents, and Afternic sales carry cents. Afternic's and
  Atom's adapters convert.
- **`price` + `buyNow`** rather than Atom's `buyNow` price or Sedo's
  `fixedPrice`: one listed price, and a flag for whether a buyer can pay it
  outright, with no negotiation. Atom: always. Afternic: whenever a Buy Now
  price is set. Sedo: `fixedprice`; DomBot doesn't use Sedo's "Seller's asking
  price" (a price with `fixedprice: 0`, neither Buy Now nor a minimum offer),
  so it reads as offers only, every price DomBot sends is Buy Now, and an
  update clears an asking price. A change has no `buyNow`. The lander doesn't change that; it only
  changes what the name's own page shows, and buyers also reach the name
  through GoDaddy and partner registrars, which show the Buy Now price and
  minimum offer.
- **What the three prices mean** (Afternic, the market with all three):
  `price` is what a buyer can pay outright; `minOffer` is the lowest offer
  that starts a negotiation (the seller may still accept below the floor);
  `floor` is the lowest price a broker may accept without asking. Afternic
  enforces minimum offer ≤ floor ≤ Buy Now, equal allowed (checked live).
- **`forSale` is separate from `status`**: a listing can be live and not for
  sale (Sedo parks it, Afternic hides it). Sedo's `not_for_sale` status
  became this flag.
- **Statuses** are the union of both cuts' values, plus `inactive` (Afternic,
  Atom's DNS-pending) and `unknown`. The raw status is always kept.
- **Sales are shared** (Atom's cut): Afternic and Atom both have them, so the
  record is shared now and Sedo reports "no sales API" through its
  capabilities.
- **`adjusted` on write results** is new: Afternic silently caps lease-to-own
  payments by price (afternic-api.md, "Observed"), and Atom may clamp Premium
  prices to a tier range. The adapter compares the saved listing with the
  change and says so.

## Capabilities

Each adapter declares what its market can do. The UI, bulk runner and MCP
read these; nothing checks a market's name.

```ts
interface MarketCapabilities {
  currencies: CurrencyCode[]; // afternic, atom: USD; sedo: EUR, USD, GBP
  minOffer: boolean; // afternic, sedo
  floor: boolean; // afternic
  discount: boolean; // atom
  leaseToOwn: boolean; // afternic
  tiers: string[] | null; // atom
  sales: boolean; // afternic, atom
  saleAuthCode: boolean; // afternic
  saleMessages: boolean; // afternic
  accountStats: boolean; // afternic, sedo
  domainStats: 'daily' | 'snapshot' | null; // atom: snapshot
  leads: boolean; // afternic
  parkingEarnings: boolean; // sedo
  searchCounts: boolean; // afternic (Domain Pro accounts only)
  accountSettings: boolean; // afternic
  relist: boolean; // afternic
  verifyDns: boolean; // atom
  asyncInsert: boolean; // sedo
  /** Names per write call: afternic 500, sedo 50, atom 1. */
  writeBatch: number;
  /** A file-based bulk path for very large pushes (afternic jobs). */
  jobs: boolean;
  /** Writes that can cost money (atom premium, boost). */
  spends: boolean;
  /** Requests a minute per account; null when unpublished (a setting). */
  rateLimit: number | null;
}
```

An unsupported field in a change (a floor for Atom, lease-to-own for Sedo) is
**rejected with a message**, never silently dropped.

## The adapter

```ts
interface MarketAdapter {
  readonly market: MarketId;
  readonly capabilities: MarketCapabilities;
  /** Settings form fields, like registrar-client's configFields. */
  readonly configFields: MarketConfigField[];
  test(): Promise<{ listings: number | null; notes: string[] }>;
  allListings(): Promise<{ listings: MarketListing[]; complete: boolean }>;
  getListings(names: readonly string[]): Promise<MarketListing[]>;
  /** At most `capabilities.writeBatch` changes; the bulk runner slices. */
  writeListings(
    changes: readonly MarketListingChange[],
  ): Promise<MarketWriteResult[]>;
  deleteListings(names: readonly string[]): Promise<MarketWriteResult[]>;
  allSales?(since?: string): Promise<MarketSale[]>;
  accountStats?(days: number): Promise<MarketStatsDay[]>;
  domainStats?(name: string, days: number): Promise<MarketStatsDay[]>;
}
```

Market-only actions (Afternic's auth code, relist and listing defaults;
Atom's discount, DNS verify, boost, grading, appraisal; Sedo's categories and
parking payments) are methods on that market's adapter, reached through the
MCP tools and UI actions listed below, each gated by a capability.

## Storage

Following docs/storage-model.md:

| Name                      | Flags  | Keyed by                 | Holds                                               |
| ------------------------- | ------ | ------------------------ | --------------------------------------------------- |
| `market-accounts`         |        | account id               | `{ market, label, enabled, registrarAccountId? }`   |
| `market-credentials`      | sealed | account id               | API keys; must be added to the desktop's sealed set |
| `market-listings`         | cache  | account                  | each account's listings as last synced              |
| `market-last-sync`        |        | account id               | when, how many, last error                          |
| `market-sales`            |        | `${accountId}:${saleId}` | sale records (never the auth code)                  |
| `market-stats`            |        | account id               | daily account `MarketStatsDay` rows, by date        |
| `market-domain-stats`     |        | `${accountId}:${name}`   | per-name views and leads, days with traffic only    |
| `market-search-snapshots` |        | `${accountId}:${name}`   | weekly snapshots of rolling search counts           |

- **Credentials** follow the Afternic plan: the desktop host only seals the
  namespaces it lists, so `market-credentials` goes in that set, and data
  bundles treat it like `registrar-credentials`.
- **`registrarAccountId`** (from the Atom plan) lets a market account borrow a
  registrar account's key when one provider is both. Dynadot built the
  Settings flow (docs/dynadot-marketplace-api.md); Spaceship SellerHub
  (docs/sellerhub-api.md) is next, then AtomRegistrar and Namecheap.
- **Sales become `sold` events.** A completed sale writes one `sold` event
  (source `sync`, date `soldOn`, amount `price`, `currency`), and so does one
  whose name has moved: the market is on to the payout (`action: 'payout'`)
  and sync saw the name leave your accounts, since no market backs out after
  the transfer (a name you bought arrives rather than leaves, so the
  purchases in a market's sales never qualify). Not if one already
  exists for that sale: the event carries `marketSale`, the sale's
  `market-sales` key (`src/core/services/markets/sale-events.ts`). A `sold`
  event you recorded yourself within 14 days of the sale is linked rather
  than duplicated. A name an account still holds is only marked sold for a
  sale in the last 90 days; an older one means you bought it back. Commission and net stay on the sale record; reports join them.
  Cancelled sales write nothing, and a sale cancelled after its event was
  written raises an alert rather than deleting the event.

## Sync

- One sync per enabled market account, on the registrar schedule (Settings →
  Sync), sharing each market's per-account rate limit with everything else on
  that key. Auto-sync runs the market accounts after the registrars, so a
  sale's "still held?" check sees the fresh portfolio.
- Sync now (the Domains page, the status bar's desktop menu, the phone menu)
  does the same: registrars, then every enabled market account. The status
  bar counts both kinds and links to Settings → Sync, which has Sync all
  accounts and lists any account that failed, is stale or never synced.
  Failures from either kind also go to the bell, the line under Sync now and
  `portfolio_alerts`. Settings → Registrars and Settings → Markets each have
  a Sync all for their own accounts.
- Listings: `allListings()` each time; an incomplete or torn read keeps the
  previous snapshot rather than dropping names.
- Refresh on Domains (a row's, or the bulk menu's) re-reads just those names
  on every enabled account with `getListings()`, alongside the registrar
  detail (`refreshMarketListings`): a name the market lists is stored fresh,
  one it no longer lists is dropped (a pending insert stays, as in sync), and
  an account that fails keeps its rows and is named in the toast. Atom reads
  one name per call, so there only names it already lists are re-read.
- Sales: full history once, then from the newest `soldOn` minus 45 days.
  Afternic filters by date, so its history is read a calendar year at a
  time, newest first, back to 2000 (`salesHistoryFrom`): a big seller's
  whole history in one request outlasted the timeout. Each year is stored as
  it lands and the account's sync state keeps how far back it got
  (`salesRead`), so a year that fails leaves a "Sales history … paused" note
  and the next sync carries on from there. Atom takes no dates and reads
  everything each time.
- Timeouts: every registrar and market request gets 90 seconds
  (`API_TIMEOUT_MS`), retries on top; the renderer gives up on a whole sync
  after 15 minutes.
- Account stats: the last few days each sync, a year on first sync.
- Per-domain stats: a slow background rotation (one call per name: hours for
  10,000 names on Afternic, longer on Atom), prioritizing names the user opens
  and names whose account-level numbers moved.

## Bulk writes

`src/core/services/markets/writes.ts` runs every market write in the
market's batch size (`capabilities.writeBatch`) and stores what the market
saved, so the Domains table shows it before the next sync.

- **Afternic, built:** 500 names a call, so a 10,000-name push is 20 calls.
  That runs directly in the request (the desktop app, or the Worker, where
  waiting on the network doesn't count against its CPU time), and returns
  one result per name.
- **Atom, built:** one name a call, so a large push takes hours. More than
  10 names on such a market (`writeBatch` 1) run as a **market job** in
  DomBot's bulk runner (`src/core/services/bulk-jobs.ts`, "Market jobs"):
  one lane per market account, persisted, a name at a time per account
  about a second apart (the market's rate, when it publishes one). Names
  whose synced listing already has the asked values are skipped without a
  call. A rate-limited name goes back in the queue (up to three times);
  every other outcome is final, since a write is never retried. It's a job
  of its own beside the registrar job, so an hours-long push doesn't hold
  up registrar bulk operations, and unlike a registrar job it resumes after
  a restart (a name that was mid-request is recorded as unknown, not
  re-sent). The Domains table's List and Delist dialog follows it with
  progress and a Stop button; MCP's `market_listings_set` and
  `market_listings_delete` return `{ job }`, and `market_job_get` reads it.
  The web host's Worker can't hold the loop, so each progress read runs it
  for a few seconds.
- Afternic's CSV jobs (`runJob`) stay available for pushes past what the
  `$each` calls handle comfortably; nothing uses them yet.
- **Sedo, built:** 50 names a call, the same direct path.
- Writes that cost money (`capabilities.spends`) need a confirmed total first.

## Domains table and actions

Once a market account is connected, Domains has three views: **Owned**,
**Listings** and **Archive** (`?view=listings`, `?view=archive`). Owned is
every name you hold. Listings opens on the ones live on a market: switching
to it turns on the Markets filter with Status set to Active, the same pick
as the Listed card, so its rows match the count in the switch. The filter
shows as on and can be changed (Not listed, Pending, Inactive, Rejected);
leaving Listings clears the Status, so Owned and Archive show every name:

- **Owned** keeps one **Listed** column for the markets: every connected
  market's logo, always in the same order, in the colour its listing cell's
  icon would have (below), or dim where the name isn't listed there. A
  click on a logo opens that market's listing editor, as a listing cell
  does in Listings. It has no per-market or
  interest columns.
- **Listings** has a column per market, Views, Leads and Searches, and
  leaves the registration settings out (renewal, auto-renew, privacy, lock,
  nameservers); Registrar and Expiration can be turned on. The Markets
  filter is always on its toolbar, and the market columns show on phones
  too.
- Each view saves its own columns. Switching keeps the filters both views
  have; Auto-renew and Created are Owned only.

The heading names the view in green ("Domains OWNED"), since the switch
sits below the cards. The switch leads the toolbar, on one line with the
search and the default filters while they fit; otherwise the if-room
filters (Pricing and Expiration on Owned) go first, and then the switch
takes a line of its own above them. That's worked out from the toolbar's
starting state (`toolbarLayout`), so setting filters never moves it.
Every table's Filters menu starts with TLD, Registrar and Folder, where it
has them.

- **A listing column per connected market** (Afternic, Atom, Sedo, …) in
  Listings, in the slot saved layouts call `listing`, so a name listed on
  two markets stays on one line: the market's price (or "Offers") right-aligned in grey, and one
  status icon at the left: a soft check when live at your DomBot price, an
  amber circled arrow up or down when the market's price is above or below
  it, an eye-slash for visibility you control (inactive or hidden), a grey
  clock for what the market will change (pending, on hold), a red warning
  when rejected, and a grey icon when sold or unknown. A price that isn't
  live is faded. The tooltip has
  the detail. A name can only be in one account per market, so each cell holds
  one listing.
  Planned: a small ownership verification mark beside the price, also in the
  empty cell of a name priced in DomBot but not listed there yet (see
  Ownership verification, "Tracking which names are set up").
- **A click on a listing cell edits that listing** on that market (or lists
  the name there, starting from its DomBot asking price). The editor shows
  only the fields the market has, read from its capabilities: a Buy Now
  price (empty for offers only), then Afternic's minimum offer, floor and
  lease-to-own (on or off, and the most monthly payments: 3, 6, 9, 12, then
  every 6 to 60, each showing its payment; a new listing starts from the
  account's lease-to-own defaults, read from Afternic's account settings);
  Sedo's currency and minimum offer; Atom's price alone. Save
  sends only the fields you changed straight to the market
  (`writeMarketListings`), makes a hidden listing visible (there's no "not
  for sale" mode in the app), re-runs a stuck listing's checks where the
  market can, and Delist takes it down. Pricing stays DomBot's own asking price; this edits what the market
  has.
- **The Markets filter** (a storefront icon, after Pricing in Add filter): the markets in play (all to start), then a listing's status
  (Active, Pending or on hold, Inactive or hidden, Rejected, or Not listed),
  its price against your DomBot price (above, below, at), and a range on its
  price. Each condition applies to one listing at a time; a name matches
  when any market in play has a listing meeting all of them, or has none
  while Not listed is picked (`src/shared/market-filter.ts`). The markets in
  play keep their columns on screen while it's set.
- **List at your price** pushes DomBot's asking prices to every market account
  you tick (all of them to start), one account after another, with results
  grouped by market. A listing that was inactive, rejected or stuck pending
  also gets the market's checks re-run (`relist`), so there's no separate
  Relist action in the app; `market_listings_relist` stays for agents.
- **Delist** ticks accounts the same way, starting from those that list the
  names.
- Both sit under Pricing, with Ownership verification TXT, in the row menu
  and in the bulk bar's Actions.

- **Views, Leads and Searches over 12 months** in Listings, sortable,
  Leads breaking ties on Views: the names buyers look at most. Views and
  leads add every market up (`getMarketTraffic().domains`); Searches are
  GoDaddy's, sent only to Discount Domain Club Domain Pro members, as its
  header's note says.
- The view switch sits above the cards, as on Renewals (Sales and
  Activity too), with the filters and Columns below.
- **Cards** above the table add up the names it shows as filtered; a card
  that matches a filter sets it. `StatCardRow` fills the width in priority
  order: three cards, a fourth from lg, a fifth from xl, so they stay one
  row; on phones two to a row (the first four), just label and number.
  - Each card is two rows: the label, then a big number with a few words
    beside it ("251 7 registrars", "60% 150/251 names"), cut short rather
    than wrapped (`StatCard` value slots).
  - Owned: Domains (registrars); Auto-renew (the share of names renewing
    on their own, with what they cost a year; a click sets Auto-renew on);
    Expiring, 30 days ("auto-renew off": names not renewing on their own,
    auto-renew off or unknown, expiring within 30 days; a click sets Expiration to the next 30
    days and Auto-renew to Off and Unknown); For sale (names live on a market; opens Listings);
    Total BIN (the BIN prices added up, with the average).
  - Listings: Listed (live on a market), Not listed (with how many are
    pending), Issues (rejected or inactive), Discrepancies (a market
    price above or below your BIN), each setting the Markets filter. They
    count the markets the Markets filter picks, so filtering to one market
    gives that market's numbers. Views and leads stay in the columns: their
    12-month window can't be changed, so a card of them would belong on a
    dashboard.
  - Archive: Sold, Expired, Deleted or removed (each sets Status), Still
    listed (live or pending on a market: to take down). Just a label and a
    number each, so both are bigger (a small `StatCard` with no hint).
  - Without a market account, Owned and Archive have three.
- Domains reads its view and the Markets and Pricing filters from the URL
  (`src/renderer/lib/domains-link.ts`).
- No offers or individual leads: Afternic's API dropped its per-name offer
  count on 2026-10-28 and has only daily lead counts (docs/afternic-api.md),
  and Sedo and Atom send none either.

## Sales tab

The Sales tab replaced the Markets page (docs/sales-tab.md); `/markets`
redirects to it. It reads sale records (`src/shared/sales.ts`), one per
sale from every source:

- `sold` events, yours, imported, or market sync's; market sales joined
  through the event's `marketSale` for commission, net, payout and the
  next step; and market sales no event records yet (under way, cancelled,
  or ones sync left unrecorded, like a sale before a buyback).
- The acquisition (`registered` or `purchased`) before each sale for cost
  and holding period, so a buyback starts a new holding. Drops, archives
  and Owned / Archive labels play no part.
- A recent sale of a name an account still holds is a sale awaiting
  transfer, not an error.
- Fees on a sale you record (the sale dialog, `domain_sale_set`): blank is
  unknown, 0 none. Net is price less fees, or the market's net. A record
  keeps its own currency; a cost paid in another is converted at the
  purchase month's average (docs/exchange-rates.md). Partial totals say how
  many sales they cover.

All or **Pending** (like Activity's Needs review; `?pending=1`): pending
is a sale under way at a market or one awaiting transfer, and the tab's
pill counts them. One row per sale, pending first, with the seller's steps
inline: Unlock on a pending sale whose name an account of yours holds
locked (one click; disabled with the reason where the registrar's API
can't unlock, and the name's detail is fetched where its registrar's list
doesn't say), then Send auth code on a sale waiting for it, which reads
the sale back so the row moves on to its next step without a sync. Where
DomBot can't get the code (the registrar's API doesn't give codes out:
Namecheap, NameSilo, Porkbun, Cloudflare, 101domain; or no one account of
yours holds the name), the step is a box to paste it into, with Send, from
the start; a fetch that fails turns into the same box. Box and button are
as short as the row's other steps, and what went wrong is a toast, so the
row keeps its height. Two buttons rather than one: a registrar that can't
give the code through its API may still unlock. A step done stays as a disabled button while the
sale is pending: Unlocked once the name is, and Auth code sent once the
market has the code, however it got there (`authCodeSent` on the sale:
Afternic's single sale says, its list doesn't, so sync reads sales under
way one by one until it does, and keeps the answer). Neither shows once
the sale is done. Then Approve transfer, once the buyer's registrar has
asked for the name and the registrar holding it is waiting on you (Dynadot
holds it five days): read live for each held name whose registrar reports
transfers out, again after each sync of its account, and one click
releases it now, reading Transfer approved
([domain-editing.md](domain-editing.md#transfers-out)). Every step the row
can take shows from the start, in order, and one waits, disabled with the
reason on hover, until the step before it is done: Send auth code until
the name is unlocked (where DomBot can unlock it; where the registrar's API
can't, it doesn't wait, so you can unlock there), and Approve transfer
until the buyer's registrar asks (Dynadot and Gandi, the registrars whose
APIs report transfers out that DomBot can read). Once the name has
moved, the market's transfer-confirmed and payout statuses (Afternic's
`CONFIRMED_TRANSFER`, `PENDING_PAYOUT`, `SCHEDULED_PAYOUT`) read Awaiting
payout, with no buttons; every sale not finished has an amber dot. Awaiting
transfer (sold, and an account of yours still holds the name) is amber like
a market's steps, with Mark
complete: a buyer often takes the name at the same registrar, so nothing
need change registrar, and marking it (`transferred` on the sold event)
stops it waiting. Filters on the sale date (a bounded range leaves
undated sales out and says how many), where, TLD, registrar and currency.
Cards above the table add up what the view and filters leave: sales
(finished and under way, with pending and cancelled), gross (with the
average), net (with fees) and profit (with ROI); holding time stays in the
table. On the Pending view, net and profit give way to what the pending
sales wait on: Needs action (an auth code or payee details) and Awaiting
transfer (at the market, or a name still in your account), then Gross to
their Pending value and, as a fifth, Expected net. Filtering by market, TLD or registrar gives
that slice's totals, in your preferred currency (or the one the Currency
filter picks), each sale in another converted at its month's average; the
line under the cards says how many were, and leaves out (and counts) any in
a currency DomBot can't convert. Rows keep their own amounts, with the
conversion on hover, and sort by the converted value. CSV export; a row menu for the name's history,
Edit sale (that sale, even an earlier one) and the market. The bell's sale
alert links here. Listing problems (rejected, pending, below your price)
stay in Domains, under the Markets filter.

Sell-through is `sellThrough` (`src/shared/market-reports.ts`) over every
sale: names sold in 12 months over names listed now plus those sold.

## Settings → Markets

As in the Afternic plan, generalized: one card per market account, built
from the adapter's `configFields` and `test()`, with the same ⋯ menu as
registrar cards. An opened card is one form with one Save. Its fields use
the registrar cards' `SettingsField` (a label, any help tucked under it, then
the control, all stacked), and its selects fit their content:

1. The market's help on where to get keys, then the **API credentials**
   (encrypted, never sent anywhere but the market). DomBot's sync notes and
   market-specific notes (Sedo's partner access, Atom's API access) sit
   above them.
2. The **Ownership Verification ID** right after them, with no heading of its
   own (see "Ownership verification" below).
3. **A small read-only "<Market> Account Settings" card,** where the market
   has anything to show: what the account has (`MarketSyncState.status`:
   for Afternic, "Discount Domain Club: Domain Pro" or "Not Domain Pro",
   read from whether search counts come back, which only Domain Pro gets;
   the API doesn't say the level; sync keeps it current) and, for Afternic, its Lease To
   Own defaults (on or off, and the Maximum Lease Period with its commission
   discount), read from `/accountSettings`. A new listing in DomBot's
   listing editor starts from those defaults. They're changed on Afternic
   (the card links to <https://www.afternic.com/account/lander>, which also
   has the lander), not in DomBot; the MCP tools `market_settings_get` and
   `market_settings_set` still read and write them.

Save tests a changed key first, so a refused one saves nothing; then it
saves the verification ID. A verification value that isn't the market's
stops it before anything is saved.

The demo connects one account on each market over an in-memory world
(`src/core/demo/markets.ts`), with listings, a year of traffic, sales, and a
sale waiting on an auth code.

## Ownership verification

**First part built (the ID setting, TXT records, market nameserver presets,
Recheck, and TXT records while listing), tracking planned.** Every market checks that you own a name before its listing goes
live or for sale, and the APIs mostly don't report it or offer a way to
complete it. Afternic marks a new listing `INACTIVE` within seconds when
another account already lists the name, and a name nobody else lists can go
live with nothing set up (seen live, docs/afternic-api.md). Sedo lists a new name not for sale, refuses to change that (`E3124`),
and shows it under "Ownership Verification Pending" on sedo.com (seen live,
docs/sedo-api.md). Atom checks DNS "at random intervals" unless asked to
check now.

### The ways markets verify

DomBot sets up the two methods in different places: TXT records with
**Ownership verification TXT…**, nameservers in the nameserver editor (a
market's set is one of its presets).

| Method             | What DomBot sets                                                      | Afternic                                                             | Sedo                      | Atom               |
| ------------------ | --------------------------------------------------------------------- | -------------------------------------------------------------------- | ------------------------- | ------------------ |
| TXT record         | A TXT record at the name's root holding the account's value, TTL 3600 | `afternic-verification-<ID>`                                         | the ID                    | the ID             |
| Market nameservers | The name's nameservers, replaced with the market's                    | `ns1/ns2.afternic.com` and `verification-<ID>.ns101.verify.hn` (NS3) | `ns1/ns2.sedoparking.com` | `ns1/ns2.atom.com` |

Sedo also takes a CNAME from the ID to `verify.sedo.com.`. DomBot leaves it
out: anywhere DomBot can add a CNAME it can add the TXT record, which does the
same.

Afternic's NS3 goes in only together with Afternic's own pair, in the same
change, and DomBot never removes it later. Its host doesn't answer DNS at all
(checked 2026-11-02: it resolves to web servers, and DNS queries to them time
out over UDP and TCP), so Afternic only looks for it in the delegation. Beside
a name's own nameservers it would be a dead third nameserver that slows some
lookups; beside Afternic's pair, for a sales lander, that doesn't matter. The
guides that describe it pair it with `ns1/ns2.afternic.com` the same way, and
GoDaddy's announcement says Afternic asks for it when another account already
lists the name: Afternic's shared pair alone can't say which account owns it.

The NS3 is written lowercase even when the ID has capitals; the TXT record
keeps the ID as Afternic shows it. Hostnames are case-insensitive, but some
registrars refuse capitals: Dynadot answered "Name server must be all
lowercase" (400) on 2026-11-03. TXT values are compared as written. DomBot
lowercases every nameserver it shows, compares, caches or sends, and so does
registrar-client.

Each market gives one verification value per account, shown only in its
dashboard. None of the APIs return it (Afternic's account settings are
lander, intake style, lease-to-own, lander options and self-broker, checked
against its OpenAPI spec; Atom's spec has no account endpoint, only verify
DNS), so the user copies it into DomBot.

What each costs:

- **A TXT record** leaves DNS where it is and adds one record. It needs the
  name's DNS hosted at the registrar account that holds it, and every
  existing record kept: registrar DNS APIs mostly replace the whole record
  set, so DomBot reads, adds and writes back (done by hand on domainio.com,
  2026-10-28: Sedo's TXT ID added beside its A, MX and SPF records). A
  registrar or DNS host only manages records while the name uses its
  nameservers (101domain says `NAMESERVERS_NOT_LOCAL`), so a name pointed at
  a market's nameservers has to move back before it can take a TXT record.
- **Market nameservers** hand the name's DNS to the market, which then serves
  its lander or parked page. That ends whatever the name did before: a
  website, or email (domainio.com, for one, forwards mail through ImprovMX).
- **Shared nameservers don't prove ownership on their own.** Anyone can
  point a name at a market's shared pair, so for a name another account
  already lists, only a TXT record (or Afternic's NS3) settles it. Seen with
  domanio.com on Sedo (2026-10-28): pointing it at `ns1/ns2.sedoparking.com`
  left it in the other account, and DomBot moved it back to 101domain's
  nameservers to add Sedo's TXT ID instead.

### Settings (built)

The Ownership Verification ID field of each market account's card (see
"Settings → Markets") is saved on the `market-accounts` record as
`verificationId`; it isn't a secret.

- **Ownership Verification ID**, labelled the same for every market. The help
  under the label is the market's menu path to it, and a link to the page:
  - Afternic: Ownership Settings → Domain Ownership Record
    (<https://www.afternic.com/account/ownership>). The TXT Record or the
    Nameserver (NS3) both work.
  - Sedo: My Domains → Domain Ownership Verification
    (<https://sedo.com/member/ownership_verification.php>), "Your personal
    ID".
  - Atom: Account Details → TXT Code
    (<https://www.atom.com/dashboard/account/details>). The page shortens it;
    its copy button copies it whole.
- You paste the whole value as the market shows it; DomBot reads the ID out
  of it on save. Spaces, quotes and a trailing dot are dropped. Afternic takes
  either value and the card then shows its NS3, to check against Afternic's
  page. Sedo's and Atom's are 40 hex characters. A value cut short ("…") is
  refused, saying to use the copy button.

### Setting it up, and asking for a check (built)

Separate actions, kept apart everywhere: the Domains bulk bar and row menu,
the MCP tools and the code. Each multi-select one works like "List at your
prices": every market account it can act on, selected to start, and nothing
for the ones it can't.

- **Ownership verification TXT…** adds each selected market account's TXT
  record at the root of the selected names, through the registrar account
  that holds each one. The markets aren't contacted. It offers only enabled
  accounts with an Ownership Verification ID saved (none saved: the menu item
  says to save one in Settings → Markets). It runs as a bulk job, with
  progress, per-name results and Activity history:
  - The write is one domain op (`txtRecords`, a list of values). For each
    name it reads the nameservers from the registrar first and skips the name
    when its DNS isn't there (another DNS host, or a market's nameservers),
    since records in the registrar's zone would do nothing. Then it reads the
    records, adds the ones missing at the root with TTL 3600 and writes the
    full set back once; a name with every record already there is skipped.
    Registrars that can't write SRV or CAA records refuse the write rather
    than drop them. Activity shows it as one DNS change ("DNS: 4 records → 6
    records").
  - Nothing records what was added. Each run checks before it changes
    anything, so running it twice does no harm.
- **A market's nameservers** are a preset in the nameserver editor, the row
  editor and the bulk Nameservers dialog alike: a **Markets** group first,
  one per enabled market account (Afternic's pair with your NS3 once its ID
  is saved, Sedo's parking pair, Atom's pair), then your recent and most
  common sets, without the sets the Markets group already shows. Every
  nameserver change, preset or not, shows one warning ("any website or email
  stops working unless the new nameservers serve it") and has a red button.
- **Recheck ownership…** asks each selected market to check the selected names
  it lists for your ownership verification (their TXT records or
  nameservers) now. It changes nothing in DNS. It offers only
  markets that can be asked (never Sedo: none of its API calls asks for a
  check, and it checks on its own), with the ones that list any of the names
  selected; results show per account.
  **Hidden from the row and bulk menus for now** (2026-11-03): Afternic's
  relist doesn't run the check (below), Sedo can't be asked, Atom takes one
  request in 12 hours, and all three check on their own. The dialog, the
  Afternic and Atom calls and `domain_listing_verify` stay.
  - **Afternic:** relist with `RESYNC` ("Re-trigger the listing process", up
    to 500 names a call). Seen live (2026-11-02), it doesn't run the
    ownership check: on two listings Afternic had marked `INACTIVE` because
    another account listed the names, with the TXT record or NS3 in place,
    `RESYNC` answered `200` and nothing changed for over an hour.
    `REACTIVATE` didn't either (2026-11-03). Afternic's dashboard has
    **Request ownership verification** for that, and the API has nothing
    like it (docs/afternic-api.md).
  - **Atom:** verify DNS. Atom takes one request per account every 12 hours
    and answers the next, for any name, "DNS check Request in progress"
    (seen live, docs/atom-api.md), so DomBot sends one name at a time and
    stops there. Whether one request checks every pending name isn't known.

### TXT records while listing (built)

"List at your prices" has **Add ownership verification TXT records**,
shown when a selected market account has an Ownership Verification ID, and off
until you check it. On List, DomBot starts the TXT job for those accounts on
the priced names a registrar account holds, in the background (the bulk bar
shows it), and pushes the prices at once: it doesn't wait, since the markets
check on their own and Recheck can ask sooner. There's no setting to do this
on every listing; it's the dialog's choice each time. Moving a name to a
market's nameservers stays a nameserver edit: it ends whatever the name did
before, which shouldn't happen as a side effect of listing.

### Tracking which names are set up (next, then later)

DomBot should know, for every name it might sell and every connected market
account, whether the name is already set up to verify, so the list flow can
say so before it changes anything. It applies once the market account is
connected, and for an account's own nameserver or TXT record, once its
verification ID is entered. A name a market already shows as live or for sale
counts as verified, whatever DNS says, so tracking matters most for pending
listings and names about to be listed.

**Only names that might be sold.** A name qualifies once it's listed on any
market, or has an asking price, minimum offer or floor in DomBot
(`domain-list-prices`). Names with neither get no status and are never
checked: they may never be for sale, and in a large portfolio they're most of
it. A name joins as soon as it's priced or listed somewhere.

**Where it shows:** in Listings, next to the price in each market's listing
cell, as a small mark: set up (and how, in the tooltip, with when it was
checked), not set up, or unknown. A name priced in DomBot but not listed on
that market yet shows it in the otherwise empty cell, so you can see it
before listing. A live listing needs no mark; its status icon already says
the market verified it. The account card counts what's not set up, and a
filter finds it.

**Phase 1: from nameservers DomBot already has.** No new requests: it's
worked out from data sync and enrichment hold, and redone when a name's
nameservers or an account's settings change. Per name and market account:

- **Market nameservers:** the name is on the market's shared pair
  (`marketNameserversFor` already recognizes them). Enough for that market,
  except where another account already lists the name.
- **Account nameserver:** one of the name's nameservers is this account's
  own (Afternic's `verification-<ID>.ns101.verify.hn`, matched against the
  account's setting, ignoring case). Another ID in the same pattern means a different
  Afternic account, worth flagging.
- **Not by nameservers:** neither. A TXT record may still cover it; that's
  phase 2.
- **Unknown:** DomBot doesn't have the nameservers yet. They come in the
  list call only from GoDaddy, Spaceship and Dynadot; other registrars'
  arrive through per-row enrichment (`getDomainDetail`, cached in
  `registrar-details`), which falls back to a DNS-over-HTTPS lookup
  (`src/core/dns.ts`).

**Phase 2: TXT records.** Checking every name's DNS records is slow for a
large portfolio, so it stays out of sync and runs only where it tells
DomBot something. Ideas:

- **Public DNS, not registrar APIs.** A DNS-over-HTTPS TXT query, with the
  same resolvers as `src/core/dns.ts`, answers for any DNS host (the
  registrar, Cloudflare, anyone else), needs no credentials, and doesn't
  touch registrar rate limits. Registrar DNS APIs stay for Apply.
- **One query covers every market.** A name's TXT answer holds all its TXT
  records, so one lookup checks each market's ID at once. The same pass can
  fill in nameservers phase 1 doesn't know yet.
- **A background queue, not part of Sync now:** a few lookups in flight,
  resumable, never ahead of anything the user is doing.
- **Of the names that qualify, only those that need it,** most urgent first: right after Apply, and
  when the user asks (Check now on selected names); names listed and still
  pending at a market; names about to be listed (the list flow checks the
  ones it's offering). Names whose nameservers already settle it, and names
  a market already shows for sale, are skipped. Everything else is checked
  rarely, or only on request.
- **Remember the results** in a namespace of its own (say
  `domain-verification`, keyed by name: when checked, and which markets'
  records were found), and check again on a schedule by result: pending
  names daily, names not set up weekly or less, names found not again
  unless their nameservers change, the account's verification ID changes,
  or the listing goes back to pending.
- **Resolver caching:** a TXT record added moments ago can be hidden behind
  a resolver's cached "no record" answer, so a check right after Apply that
  finds nothing should try again later rather than report a failure.
- **At 10,000 names:** about 10 lookups a second makes a full pass about 17
  minutes, but with the rules above a normal day checks only pending and new
  names. The Worker has a per-invocation subrequest limit, so it works
  through the queue in batches across runs.

### Build order

1. **Built:** the ID setting, Ownership verification TXT…, the market
   nameserver presets, Recheck ownership…, TXT records while listing, and the
   MCP tools.
2. **Next:** tracking phase 1 (from the nameservers DomBot already has), with
   the mark in the listing cells, the account card's count and the filter.
3. **Later:** tracking phase 2, checking TXT records.

Each market declares its nameservers next to its client
(`src/core/markets/<market>/nameservers.ts`), published in the catalog as
`MarketInfo.nameservers`; the Nameservers filter groups by them, and
`defaultMarketNameservers` gives the pair to point a name at. Status stays as
it is: a name is `pending` until the market puts it up for sale (already the
case for Sedo, `asyncInsert`).

Open: whether a TXT record can be removed once a market has verified a name,
how each market reports a failed check, whether Afternic ever verifies a
name another account lists from DNS alone (without its dashboard's Request
ownership verification) and how long that takes, and whether one Atom
request checks every pending name.

## MCP

The tool list, for all markets (naming as docs/mcp-tools.md). A tool or
parameter a market can't support fails with "not supported for <market>",
from its capabilities, never empty data.

Accounts: `market_list`, `market_test`, `market_sync`, `market_set_enabled`.

Listings:

- `market_listings`: query synced listings across accounts (status, forSale,
  price ranges, tier, discount, offers, searches, …).
- `domain_listing_get`, `domain_listing_set`, `domain_listing_delete`.
- `market_listings_set` (explicit changes, or `fromAskingPrice` to push
  DomBot's prices), `market_listings_delete`: any number of names, one
  result per name.
- `portfolio_query` gains `listedOn` / `notListedOn`.

Sales and stats: `market_sales`, `market_sale_get`, `market_stats_get`,
`domain_stats_get`.

Market-only actions, each with a `market` parameter and gated by a
capability:

| Tool                           | Capability            | Market         |
| ------------------------------ | --------------------- | -------------- |
| `market_sale_auth_code_set`    | `saleAuthCode`        | Afternic       |
| `market_sale_message_send`     | `saleMessages`        | Afternic       |
| `market_settings_get`/`_set`   | `accountSettings`     | Afternic       |
| `market_listings_relist`       | `relist`              | Afternic       |
| `domain_listing_discount_set`  | `discount`            | Atom           |
| `domain_listing_verify`        | `verifyDns`, `relist` | Atom, Afternic |
| `domain_listing_boost`         | `spends`              | Atom           |
| `market_grading_submit`/`_get` | —                     | Atom           |
| `domain_appraisal_get`         | —                     | Atom           |
| `market_categories_get`        | —                     | Atom, Sedo     |
| `market_payments_get`          | `parkingEarnings`     | Sedo           |

`domain_listing_verify` is Recheck ownership (Atom's verify DNS, Afternic's
relist with `RESYNC`). `domain_verification_apply` adds market accounts'
ownership verification TXT records, `market_verification_set` saves an
account's ID, and `market_list` gives each account's `verificationNameservers`
for `domain_nameservers_set` (see Ownership verification).

Anything that spends money takes `confirmSpend: true`; anything that reaches
a person (a sale message) says so in its description.

## Order of work

1. **Shared types and the Afternic adapter** (done) (`src/core/markets/types.ts`,
   `src/core/services/markets/afternic.ts`), with unit tests mapping the
   Afternic fixtures.
2. **Afternic phase 4 on top of them** (done): storage namespaces, sync,
   Settings → Markets, listing columns and the listing filter, `sold`
   events, read-only MCP tools.
3. **Afternic phases 5–6** (done): writes, reporting.
4. **Atom and Sedo** (done): client, adapter, then their capability-gated
   extras, built from their docs and verified live once credentials arrived
   (2026-10-28). Atom's API access needs approval and 500+ listings; Sedo
   needs a partner ID and sign key. Atom also brought market bulk jobs (see "Bulk writes"). Status and
   what's left: atom-api.md, "Status"; sedo-api.md.
5. **Ownership verification** for every market: settings, Apply and Request
   built; choosing a method when listing and tracking come next (see
   Ownership verification, "Build order").
6. **Spaceship SellerHub** (built, reads verified live): on the Spaceship
   registrar account's key, as Dynadot's market is on Dynadot's; see
   docs/sellerhub-api.md.

## Open questions

1. Market rate limits for Atom and Sedo are unpublished. Atom drew no
   throttling at about 300 calls a minute, and its client paces at 120; its
   DNS check is limited to one per account every 12 hours. Sedo's default
   (60 a minute) is a guess until throttling shows or Sedo says.
