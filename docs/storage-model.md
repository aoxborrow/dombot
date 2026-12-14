# Storage model

The naming and keying standard for everything DomBot persists, the domain
event history (`domain-events`), and the migrations that move older installs
and backups onto it. Imported domains and the CSV import are described in
[domain-import-export.md](domain-import-export.md).

## Two kinds of domain data

|                   | Registrar-reported                           | Yours                                                                   |
| ----------------- | -------------------------------------------- | ----------------------------------------------------------------------- |
| Examples          | the account's name list, expiry, nameservers | notes, purchases, sales, folders, price overrides, manually added names |
| Keyed by          | account                                      | domain name                                                             |
| Can be re-fetched | yes                                          | no                                                                      |
| Authority         | the registrar                                | you                                                                     |
| Namespace prefix  | `registrar-`                                 | `domain-`, `imported-domains`                                           |

The Domains page merges the two: the registrar's list plus imported domains,
annotated with your notes, folders, prices, and history.

## Naming

Kebab-case: `<subject>-<plural noun>`. Names describe the data, not how it's
treated. Behavior is declared where the namespace is created:

```ts
new Namespace('registrar-domains', { cache: true }); // Clear cache wipes it
new Namespace('meta', { local: true }); // never exported
new Namespace('domain-events'); // default: kept, exported
```

`clearAll` and `exportNamespaces` read those flags from the registry, so a new
namespace needs no entry in a hand-kept list. Encryption stays an explicit
set passed to `EncryptedDocStore`.

| Older name                               | Name                      | Flags  | Keyed by                   | Holds                                             |
| ---------------------------------------- | ------------------------- | ------ | -------------------------- | ------------------------------------------------- |
| `cache-portfolio`                        | `registrar-domains`       | cache  | account                    | each account's name list, as reported             |
| `cache-detail`                           | `registrar-details`       | cache  | account + name             | per-domain detail from the registrar              |
| `tld-rates`                              | `registrar-tld-rates`     | cache  | account or registrar + TLD | fetched renewal rates                             |
| `registration-lookups`                   | `rdap-lookups`            | cache  | name                       | public RDAP registration data                     |
| `registrar-accounts`                     | _(unchanged)_             |        | account id                 | connected accounts                                |
| `credentials`                            | `registrar-credentials`   | sealed | account id                 | API keys                                          |
| `proxies`                                | `registrar-proxies`       | sealed | proxy id                   | proxy profiles                                    |
| `registrar-state`                        | `registrars`              |        | fixed keys                 | which registrars are switched on                  |
| —                                        | `registrar-last-sync`     |        | account id                 | names (and expiries) each account's last sync saw |
| —                                        | `imported-domains`        |        | name                       | names you add that no connected registrar reports |
| —                                        | `domain-notes`            |        | note id                    | notes on a domain, or on one of its events        |
| `domain-purchases` + `portfolio-changes` | `domain-events`           |        | event id                   | purchases, sales, arrivals, moves, drops          |
| `folders` (`assignments` key)            | `domain-folders`          |        | name                       | name → folder id                                  |
| `folders` (`folders` key)                | `folders`                 |        | folder id                  | folder definitions                                |
| `pricing-overrides`                      | `domain-prices`           |        | name                       | your manual renewal price, with its currency      |
| —                                        | `domain-list-prices`      |        | name                       | your BIN price, minimum offer, and floor          |
| —                                        | `domain-spellings`        |        | name                       | your capitalization of a name (`DomBot.ai`)       |
| —                                        | `market-accounts`         |        | account id                 | connected market accounts (docs/markets.md)       |
| —                                        | `market-credentials`      | sealed | account id                 | market API keys                                   |
| —                                        | `market-listings`         | cache  | account + name             | each market account's listings as last synced     |
| —                                        | `market-last-sync`        |        | account id                 | when each market account last synced, and errors  |
| —                                        | `market-sales`            |        | account + sale id          | market sale records (never auth codes)            |
| —                                        | `market-stats`            |        | account id                 | daily views and leads per market account          |
| —                                        | `market-domain-stats`     |        | account + name             | per-name views and leads, days with traffic only  |
| —                                        | `market-search-snapshots` |        | account + name             | weekly snapshots of GoDaddy search counts         |
| —                                        | `exchange-rates`          | cache  | month or day               | ECB rates since the shipped archive               |
| `settings`, `bulk-jobs`, `mcp`           | _(unchanged)_             |        |                            | app-level                                         |
| `meta`                                   | _(unchanged)_             | local  |                            | this install only                                 |

Clear cache wipes every `cache` namespace, `registrar-tld-rates` and
`rdap-lookups` included; the next sync refetches them.

## Keys

- **Anything about a name, wherever it's held:** `toAscii(name)` from
  `src/shared/domain-name.ts` — lowercased, protocol and outer dots stripped,
  punycode. `Münich.DE`, `https://münich.de/`, and `xn--mnich-kva.de` are one
  key. `toUnicode` is for display only.
- **Anything about one account's copy of a name** (registrar cache only):
  `${accountId}:${toAscii(name)}`.
- Older installs keyed folders and prices by `${accountId ?? registrar}:`;
  migration 1 re-keys them by name.

Folders and price overrides are keyed by name, so they follow a domain when it
moves between accounts. A name held by two accounts at once (mid-transfer)
shares one folder and one price.

A record written under any other spelling can't be found by key. A market
can send a sold name in capitals (`EXAMPLE.COM`), so `market-sales` and
`domain-events` are written under `toAscii`, and their readers key records an
older build saved in a market's spelling the same way.

### Capitalization

`domain-spellings` holds how you want a name shown, like `DomBot.ai` for
`dombot.ai` (`src/shared/domain-spelling.ts`). It only changes how the name
reads: every key, comparison and registrar call still uses `toAscii`, and the
plain lowercase spelling is stored as no entry. Only you set it: the row
menu's Capitalization…, a Domain (or IDN) cell typed with capitals on import
(a name in capitals end to end, as some registrars export every name, is
left out), or `domain_capitalization_set`. A registrar's or market's own
capitals never write here. Saving one sends it as the display name to the
markets that show buyers one (`displayName` in a market's capabilities:
Afternic and SellerHub) where they list the name, and every later listing
write to those markets carries it. Registrars get the name as before. The
DomBot CSV writes it in `Domain` (`IDN` for an internationalized name), so
an export imports back with it.

## Domain events

One document per event in `domain-events`, keyed by a time-sortable id, so a
new event writes one small row and never rewrites the history.

Event types and sources are const maps in `src/shared/domain-events.ts`, in
the same style as `IpcChannels`, so code reads `DomainEventType.Removed`
rather than a bare string. The stored value is the lowercase string, which
never changes once written; renaming a constant is free, renaming a value
needs a migration.

```ts
export const DomainEventType = {
  // Something you did.
  Registered: 'registered', // hand-registered as a new name
  Purchased: 'purchased', // bought from someone (aftermarket, private)
  Sold: 'sold',
  Renewed: 'renewed', // renewals DomBot makes or sync sees
  // Something sync saw.
  Added: 'added', // the name appeared in an account
  Removed: 'removed', // the name is gone from an account
  Moved: 'moved', // gone from one of your accounts, appeared in another
  // A setting changed (auto-renew, privacy, nameservers…): never an alert.
  Changed: 'changed',
} as const;
export type DomainEventType =
  (typeof DomainEventType)[keyof typeof DomainEventType];

export const DomainEventSource = {
  User: 'user',
  Sync: 'sync',
  Import: 'import',
  Lookup: 'lookup', // the registration check (none written today)
  Agent: 'agent', // an MCP client, on your behalf
  Bulk: 'bulk', // a bulk job you started
} as const;
export type DomainEventSource =
  (typeof DomainEventSource)[keyof typeof DomainEventSource];

interface DomainEvent {
  id: string; // time-sortable (ULID-style), also the storage key
  domain: string; // toAscii(name)
  type: DomainEventType;
  date: string | null; // YYYY-MM-DD, the day it happened; user-editable (null: a purchase or sale recorded without its day)
  createdAt: number; // ms epoch, when DomBot recorded it
  updatedAt: number | null; // ms epoch, last edit
  source: DomainEventSource;
  accountId?: string | null;
  fromAccountId?: string | null; // moved
  toAccountId?: string | null; // moved
  amount?: string | null; // canonical decimal, e.g. "19.99", "1500" (money.ts)
  currency?: CurrencyCode | null; // ISO 4217, from CURRENCIES
  years?: number | null; // registered, purchased, renewed: term length
  expires?: string; // removed: the expiry sync last saw, when it had passed (a lapse)
  resolves?: string; // a user event closing a sync-detected one
  marketSale?: string; // sold: the market-sales key it came from (docs/markets.md)
  dismissed?: boolean; // sync alert acknowledged with no action
  dropped?: boolean; // removed: you marked it dropped; counts as dismissed
  setting?: DomainSetting; // changed: autoRenew, privacy, lock, nameservers, …
  before?: boolean | string[]; // changed: the old value, when DomBot knew it
  after?: boolean | string[]; // changed: the new value
}
```

- **Repeats are normal.** Let a name go and buy it back: two `purchased`
  events. The cost basis shown in the table is the latest `purchased` or
  `registered` since the last `sold`.
- **No separate transfer type.** DomBot sees accounts, not registrar
  transfers, so a transfer always lands as one of the sync events: to another
  of your accounts (even at another registrar) is `moved`; to someone else is
  `removed`, resolved as `sold`; in from outside is `added`, resolved as
  `purchased`.
- **Timestamps follow the codebase.** Something DomBot records is `…At:
number` (ms epoch, like `createdAt`, `startedAt`, `fetchedAt`); a calendar
  day is a `YYYY-MM-DD` string (like `purchaseDate`), so it can't shift with
  the timezone. A sync event's `date` is the day of the sync; `createdAt` has
  the exact time.
- **Amounts are decimal strings:** digits and an optional
  period, with exactly the currency's decimal places (USD 2, JPY 0, KWD 3). A
  string is exact (no float rounding), reads as money in a data file, and
  exports to CSV unchanged, and the same text imports back. Code that needs to
  sum or compare parses it to integer minor units for the calculation.
- **Currencies are a fixed list.** `CURRENCIES` in `src/shared/currencies.ts`
  holds every active ISO 4217 code with its decimal places, and `CurrencyCode`
  is derived from it. A static list, not `Intl.supportedValuesOf`, so Electron,
  browsers, and the Worker all accept the same codes. Recently withdrawn codes
  (HRK, BGN, ANG, …) stay on it so a purchase recorded in one stays valid; the
  picker lists them last.
- **Notes point at events, not the other way round.** An event has no text;
  a `domain-notes` record can reference it (see below).
- **Amount and currency travel together.** Both set or both null.
- **`years` spreads a cost.** A 3-year renewal's amount covers three years, so
  a yearly view divides by `years` instead of charging it all to one year.
- **You vs. sync.** `added` and `removed` only say that a name appeared in or
  disappeared from an account; they don't say why. The user events say what
  happened (`purchased`, `sold`), usually resolving a sync one.
- **Sync writes, you resolve.** A sync that no longer sees a name writes
  `removed` (`source: 'sync'`) and raises an alert. Marking it Sold writes
  `sold` with `resolves: <removed id>`; Dismiss sets `dismissed` on the
  `removed` event and records nothing else. A name that leaves after its
  expiry date writes `removed` with `expires` and `dismissed` already set: it
  lapsed, and there's nothing to review. Baselining (the first sync of an account creates no alerts) is a
  `trackedSince` timestamp on the account's
  `registrar-accounts` record, also shown as "Tracking changes since" on the
  Activity page.
- **The baseline travels with the history.** The marker, the list sync diffs
  against, and `domain-events` must move together, so all three live in
  exported namespaces, never `meta` (which is `local`). The list is
  `registrar-last-sync` (each account's names as its last successful sync saw
  them), not the `registrar-domains` cache, so Clear cache can't make sync
  miss a change. After an import or a remote Pull, the next sync continues the
  imported history instead of re-baselining (missing real changes) or diffing
  against a list that doesn't match the imported events (inventing `added`
  and `removed`).
- **Renewals.** Each renewal is one `renewed` event, dated the day it
  was seen, with `accountId` and `years`:
  - **DomBot's.** A renew op the registrar confirms writes `source: 'user'`
    from a row action, `'bulk'` from bulk renew, and `'agent'` from MCP
    `domain_renew`. The amount is only what the
    registrar charged, when its response carries a `charge`; otherwise none.
    Bulk renew writes a slice's events in one `putEvents`. An `unknown`
    outcome writes nothing; sync records it once the expiry moves.
  - **Sync's.** `registrar-last-sync` keeps each name's expiry beside the
    names (`expirations: { name: 'YYYY-MM-DD' }`). An expiry that moved
    forward by 300 days or more writes `source: 'sync'`, `years` = days /
    365.25 rounded, no amount. Smaller shifts record nothing. A record
    without `expirations` (an older build) means "unknown": that sync fills it
    in and records nothing. A move whose expiry also went forward (a transfer
    adds a year) gets a `renewed` as well.
  - **Once only.** A confirmed DomBot renewal marks the name `awaiting` in
    its account's `registrar-last-sync` record, with the years it added. The
    next forward jump sync sees for it, however many syncs later a slow
    registrar shows it, is that renewal: it clears the mark, and only years
    beyond it (a transfer's, an auto-renewal's) are written. A mark no jump
    claims in 90 days is dropped.
  - **Undone.** An expiry that moves back by at least the years the latest
    sync-written `renewed` recorded (a renewal reversed in the grace period)
    deletes that event.
  - Renewals are never alerts, and don't change Owned / Archive. An event
    without an amount is priced when read (manual price → quote → TLD rate →
    base database), as an estimate.
- **Settings changes.** A write that changes a name's setting writes one
  `changed` event, dated the day it was made, with `accountId`, the
  `setting`, its `after` and, when DomBot knew it, its `before`. It's the
  name's record of when auto-renew went off (how you let a name go,
  [owned-and-archive.md](owned-and-archive.md)), when nameservers moved, and
  who did it.
  - **Where they're written.** `applyDomainOp` writes them, so a row control
    (`source: 'user'`), a bulk job (`'bulk'`, a slice's events in one
    `putEvents`, like renewals) and the MCP `domain_*` tools (`'agent'`) all
    record the same way. The MCP-only `domain_dns_set` and
    `domain_contacts_set` write their own (`dns`: the records; `contacts`: the
    roles changed, never the contact details). An imported name's auto-renew,
    edited in the app (`'user'`) or by a CSV import (`'import'`, with its
    `importId`), writes one too.
  - **What's recorded.** Only a confirmed change: a failure, a skip, or an
    `unknown` outcome writes nothing. A setting DomBot knew was already at
    the new value writes nothing either, so a bulk "auto-renew on" over a
    mixed selection records only the names it changed. `before` comes from
    the cache (the fetched detail, then the list row) and is left out when
    the list doesn't carry that setting reliably. Forwarding is a full
    replace and its old rules aren't kept, so it never has a `before`.
    On/off settings are booleans; lists (nameservers, forwarding rules, DNS
    records, contact roles) are short readable lines.
  - **Never alerts.** They don't need review and don't change Owned /
    Archive. Activity shows them as **Changed**, with a **Changes** filter by
    setting.
- **CSV import edits, it doesn't append.** A purchase in an imported row
  updates the name's current purchase or registration in place (type, date,
  amount, years), and a sale updates the current sale, so importing the same
  file twice changes nothing the second time. Only a purchase dated after the
  name's last sale (a buy-back) records a new event.
- **Merge-ready.** Ids are unique across instances, so a future remote sync
  ([#145](https://github.com/aoxborrow/dombot/issues/145)) can union
  `domain-events` by id instead of overwriting it.

## Owned and Archive

The Domains page switches between **Owned** and **Archive**. Archive holds
only names you no longer have; nothing you hold goes there by hand. Not
renewing a name means turning off its auto-renew at the registrar. The full
design is [owned-and-archive.md](owned-and-archive.md); the code is
`src/shared/ownership.ts` (`standingOf`).

- **Nothing about it is stored but the events.** Owned's states (Expiring,
  Sold awaiting transfer) and Archive's labels are worked out when shown,
  from the event log, the row, and the registration lookup.
- **A name an account holds is always Owned.** A sale recorded on it shows a
  Sold pill until the buyer takes it; auto-renew off within 30 days of expiry
  shows Expiring, beside the registrar's Expired, Grace and Redemption pills.
- **Archive labels, in order:** Sold (a sale on record since the name last
  arrived), Deleted (the lookup says nobody holds it), Expired (it left after
  its last known expiry: the `expires` on its `removed`), and Removed (it left
  early with no sale; the one to review, as Sold or Dismiss).
- **Imported names** reach Archive through a sale, the lookup, or 90 days
  past their expiry date. No sync sees them leave.
- **`added` brings a name back** to Owned, and a sale before it is history.
  A `moved` that finds a departed name in another account does the same for
  the removal.

### The lookup

`rdap-lookups` (the registration check) is a cache. Its definite "not
registered" makes a departed or expired imported name Deleted; it writes no
event. A network error, timeout, any other status, or a 404 from the
`rdap.org` redirector itself counts as unknown and changes nothing. All RDAP
should move to one central module
([#105](https://github.com/aoxborrow/dombot/issues/105)).

- **No derived "transferred" label.** RDAP only shows the registrar; an expired
  name sold or auctioned at the same registrar never changes registrar, and
  the registrant is redacted under GDPR (and registrar-scoped where present),
  so ownership can't be read from it.

### Delete

**Delete** removes everything DomBot holds about a name: its
events, notes, folder, prices, and imported-domain entry. It's only for names
no connected account holds (imported names and Archive names), and it's for
mistakes and names you never want to see again, not for recording what
happened. A name an account holds can't be deleted; turn its auto-renew off
to let it go.

## Activity and alerts

### Activity page

A top-level **Activity** page (beside Domains and Renewals) lists every domain
event in one table, newest first: date, domain, what happened, account(s),
amount or setting changed, and source (you, sync, import, lookup, agent,
bulk). It filters by event type, setting changed, domain, account, source, and
date range; a switch shows All or Needs review
([unrecorded-activity.md](unrecorded-activity.md)). It reuses the Domains
table's sorting, paging, and sticky header. A domain's row menu gets "Activity",
which opens the same table filtered to that name.

- **New and Needs review.** A new row is an alert nobody has answered or
  dismissed (`isOpenAlert`), highlighted like unread mail; the bell and the
  Activity tab count them. Needs review (`needsReviewIds` in
  `src/shared/review.ts`) lists every new one and every arrival or departure
  still missing its money, dismissed or not: a departure is answered by a lapse,
  a sale for that holding, or Mark dropped; an arrival by a registration or
  purchase for its holding. An alert written already dismissed (no
  `updatedAt`: an import of a lapsed name) is its writer's answer.

- **One row per event.** A resolved alert keeps its outcome ("Sold", "Came
  back", "Dismissed") with Undo, so a misclick is visible and fixable; the
  resolving event is its own row too. Nothing disappears.
- **Answers inline.** On a row that needs review, right after the name:
  `added`: Record registration (one click, at the registrar's fee) and Record
  purchase…; `removed`: Record sale… and Mark dropped (`dropped` on the
  event: it left and no money came back); and Dismiss while it's new. The ⋯
  menu has every option, and the selection bar the one-click ones. `moved` is
  info only.
- **Your own actions are rows too** (purchases, sales, imports), so Activity is
  the ledger a financial dashboard
  ([#112](https://github.com/aoxborrow/dombot/issues/112)) would build on.
- **Existing portfolios start empty.** An account's first sync only records a
  starting point, so Activity says "Tracking changes since <date>" instead of
  inventing past `added` events.

### The bell

The header bell always opens a dropdown, and never goes away (it shows at zero
too). Every row has one shape: an icon colored by how much it needs you, what
happened, and when. In order: a new DomBot release (green), amounts in
currencies DomBot can't convert (gray), market sales waiting on you (amber),
registrar and market sync failures (red, the only red), then the names that
left or arrived that are still new, in their Activity Type colors (blue in,
plain out). It only tells you; the answers are on Activity.

Its header says "N new", and its badge counts everything, colored as the rows:
red with a sync error, amber with a sale to act on, plain for names, green for
an update. "View activity" opens Needs review, and a name's row opens it on
that name.

## Imported domains and notes

`imported-domains` holds names you own that no
connected registrar reports — typed in, or imported from a CSV:

```ts
interface ImportedDomain {
  registrar: RegistrarName | null; // a registrar DomBot knows, or null
  registrarLabel?: string | null; // free text otherwise, e.g. "Epik"
  expirationDate?: string | null; // YYYY-MM-DD
  createdDate?: string | null; // YYYY-MM-DD, registration date
  autoRenew?: boolean | null;
  addedAt: number; // ms epoch
  updatedAt: number | null; // ms epoch
  importId?: string | null; // the import that added it
}
```

They join the Domains table beside the registrar list and take folders,
prices, notes, and events like any other name. Clear cache never touches them.
Adding one writes `added` (`source: 'user'`, or `'import'` from a CSV) with no
account; like a sync arrival, it waits for review. If a connected registrar
later reports the same name (on the account's first sync too), sync removes
the `imported-domains` entry, the registrar's row takes over, and the diff
records a `moved` from no account. Notes, events, folders, and prices are
keyed by name, not by the imported entry, so they carry straight across; the
name never leaves the table, it only changes source.

`domain-notes` holds note records, keyed by note id, for any domain:

```ts
interface DomainNote {
  id: string; // storage key
  domain: string; // toAscii(name)
  eventId: string | null; // null: about the name; set: about that event
  text: string;
  createdAt: number; // ms epoch
  updatedAt: number | null; // ms epoch
}
```

The name's general note is the one with `eventId: null`. A sale or purchase can carry its
own note ("via Afternic, paid through Escrow.com") by pointing at its event.
The link lives on the note, so events stay small, an event can have several
notes, and deleting an event deletes its notes.

Notes stay their own namespace rather than fields on a catch-all per-name
record: each `domain-*` namespace holds one thing, so a future merge can't
collide two unrelated edits to the same name. A new per-name field (tags, the
BIN price in `domain-list-prices`) gets its own small namespace.

## Migration

A schema version lives in `meta` (`schemaVersion`).
`runMigrations(raw, store)` (`src/core/storage/migrations.ts`) runs before
`hydrateStores()` on both hosts: in `initStorage` on desktop, and in the
Worker's per-isolate boot, which every request awaits.

**Migration 1:**

1. Split `folders`: the `folders` key stays, the `assignments` map becomes one
   `domain-folders` entry per name (the legacy built-in folder ids are
   dropped on the way since migration 5).
2. For each renamed namespace: `list(old)` → `putMany(new, …)` →
   `clear(old)`. Skipped when `old` is empty, so a rerun is harmless.
   `pricing-overrides` is re-keyed from `${accountId ?? registrar}:${name}`
   to `toAscii(name)` on the way.
3. Set `schemaVersion = 1`.

Re-keying by name can collide when two accounts held the same name with
different values. The first entry found wins and the rest are logged. (It only
happens for a name held by two accounts at once, i.e. mid-transfer.)

`raw` is the store **beneath** `EncryptedDocStore`, so renames copy values
exactly as stored: sealed values move as ciphertext, and a value the cipher
can't open right now (a locked desktop keyring) is moved rather than dropped.
The sealed-namespace set switches to the new names in the same release. The
folder map is the one value that has to be read; it goes through the
configured `store`, and if it exists but can't be opened the migration stops
before changing anything and retries on the next start.

The copies use `putMany`, so a large portfolio stays within the Worker
subrequest limit. Two Worker isolates booting at once can both run it;
copy-then-clear makes that safe, and the only exposure is a write landing in
a new namespace in the moment another isolate is still copying into it, which
is limited to the first requests after deploying this release.

**Migration 2** (the domain history) repointed `__archive__` folder
assignments at the built-in Hidden folder (`__hidden__`). Migration 5 removes
both, so the step now only sets `schemaVersion = 2`.

**Migration 3** (renewal prices in any currency, [domain-import-export.md](domain-import-export.md#renewal-prices-in-any-currency)):

1. Every `domain-prices` value that's a bare number (the old USD form) becomes
   `{ amount, currency: 'USD' }`, with the amount as a canonical decimal. A
   value that doesn't hold is dropped.
2. Set `schemaVersion = 3`. A bundle before v7 gets the same conversion on
   import.

**Migration 4** moved `manual-domains` to `imported-domains`.

**Migration 5** (Archive holds only names you no longer have,
[owned-and-archive.md](owned-and-archive.md)):

1. Every `dropped` and `archived` event is deleted. A held name that was
   marked comes back to Owned; one that left is labeled from the facts.
2. Every `domain-folders` entry pointing at `__hidden__` (or `__archive__`)
   is deleted, so those names go back to no folder.
3. Set `schemaVersion = 5`. A bundle of any version gets the same two
   deletions on import, so the bundle version is unchanged: an older build
   reading a newer file loses nothing.

## Data bundle versions

**Rule:** any release that adds a namespace that isn't a cache bumps
`BUNDLE_VERSION`. An older build skips namespaces it doesn't know, so without
the bump it would import a newer file "successfully" and silently drop that
data. The bump makes the older build refuse the file with "made by a newer
DomBot".

- **v10** adds `domain-spellings`.
- **v9** adds the market namespaces.
- **v8** adds `imported-domains`.
- **v7** stores manual renewal prices with a currency. An older build would
  read the new values as no price, so it must refuse the file. Rule: changing
  the shape of an exported namespace's values bumps the version too.
- **v6** adds `domain-list-prices`.
- **v5** adds the domain history (`domain-events`, `domain-notes`,
  `registrar-last-sync`). A v4 file imports into v5 unchanged; it just has no
  history.
- **v4** renamed the namespaces. `parseBundle` accepts v1–v3 by mapping old
  names to new ones and re-keying folders and prices, the same way the
  migration does, so every existing backup still imports.

Namespaces flagged `local` are never exported and never replaced by an
import; today that's only `meta`. An unknown namespace in a file is skipped.

## Decided

- **Event ids carry their date.** A time-sortable id (ULID-style: a
  millisecond timestamp prefix plus randomness), so ids sort by when the event
  was recorded and stay unique across instances.

## Future work

- **The central RDAP module**
  ([#105](https://github.com/aoxborrow/dombot/issues/105)): one path for
  Deleted, and a later expiry from RDAP updating an imported name's date.
- **Changes made at the registrar.** A setting changed outside DomBot
  (Cloudflare and 101domain auto-renew can only be changed there) shows only
  as a new value after sync. `registrar-last-sync` could keep each name's
  settings beside its expiry, so sync writes `changed` with `source: 'sync'`.
- **Bulk Record purchase** on Activity and Domains
  ([#148](https://github.com/aoxborrow/dombot/issues/148)). The other bulk
  answers (Record registration, Record sale, Mark dropped, Dismiss) are
  built.
- **Venues** ([#109](https://github.com/aoxborrow/dombot/issues/109)).
  `registered`, `purchased`, and `sold` get a `venueId`. The list is every
  registrar DomBot supports, then built-in marketplaces (Afternic, Sedo, …),
  then custom venues. Each venue holds dated commission rates, so fees are
  derived rather than entered per sale, and a rate change never rewrites a
  past one.
- **Installments** ([#110](https://github.com/aoxborrow/dombot/issues/110)).
  A sale paid in installments stays one `sold` event; individual payments
  aren't recorded. The event gains the terms (number of payments, frequency,
  down payment) and, if the plan ends early, whether it was paid off or
  defaulted, so the dashboard can show the schedule.
- **Financial dashboard and exchange rates**
  ([#112](https://github.com/aoxborrow/dombot/issues/112)). Totals across
  currencies need a rate per event. Each event already has its `date` and
  `currency`, so historical rates can be looked up later without changing
  stored events.
- **MCP access to ownership, history and Activity**
  ([#111](https://github.com/aoxborrow/dombot/issues/111)).
