import { GODADDY_QUOTE_NOTE } from '../../shared/ipc';
import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type {
  OperationResult,
  RegistrarName,
} from '@aoxborrow/registrar-client';
import { missingFeatureReason } from '../../shared/domain-ops';
import {
  resolveDomainAccount,
  resolveAccount,
  findRegistrarsForDomain,
  getActiveRegistrars,
  getConfiguredRegistrars,
  getDomainDetail,
  getMergedPortfolio,
  getPortfolio,
  getPortfolioPricing,
  getRegistrarClient,
  getRegistrarFeatures,
  getRegistrarMetadata,
  registerDomainCached,
  registrarNames,
  setRegistrarEnabledCached,
  getRenewalPriceLive,
  syncRegistrar,
} from '../services/registrars';
import { accountById } from '../services/accounts';
import { getImportedDomains } from '../services/imported-domains';
import { getListPrices, setListPrices } from '../services/list-prices';
import {
  domainSpelling,
  setDomainSpellings,
} from '../services/domain-spellings';
import { pushSpellings } from '../services/markets/writes';
import {
  getPurchases,
  holdings,
  setNotes,
  setPurchase,
  setSale,
} from '../services/purchases';
import { getManualPrices, setManualPrice } from '../services/pricing';
import {
  setAlertsDismissed,
  setDeparturesDropped,
  setSaleTransferred,
} from '../services/domain-history';
import { applyDomainOp, getTransferOut } from '../services/domain-ops';
import {
  eventsFor,
  listEvents,
  nameNote,
  putEvents,
} from '../services/domain-events';
import { changeEvent } from '../services/domain-changes';
import { dnsRecordLine, type SettingChange } from '../../shared/domain-changes';
import {
  marketSyncFailures,
  notifications,
  reviewAlerts,
  type SyncFailure,
} from '../../shared/notifications';
import {
  DomainEventSource,
  DomainEventType,
  DomainSetting,
  localDay,
  type DomainEvent,
} from '../../shared/domain-events';
import {
  assignFolder,
  createFolder,
  deleteFolder,
  getFolders,
  reorderFolders,
  updateFolder,
} from '../services/folders';
import { broadcastPortfolioChanged } from '../events';
import { assertDomainName, toAscii } from '../../shared/domain-name';
import {
  FOLDER_COLORS,
  type DomainOp,
  type FolderColor,
  type Portfolio,
} from '../../shared/ipc';
import { importedRows } from '../../shared/imported-domains';
import {
  archiveRows,
  ownershipByDomain,
  standingOf,
} from '../../shared/ownership';
import { cachedRegistered } from '../services/registration-lookup';
import {
  DEFAULT_LIMIT,
  MAX_LIMIT,
  isStaleAt,
  queryPortfolio,
  resolveFolderId,
  staleAccounts,
  type QueryArgs,
  type QueryResult,
} from './portfolio-query';
import { registerMarketTools } from './market-tools';
import { marketListings, marketSales } from '../services/markets/sync';
import { exchangeRates } from '../services/exchange-rates';
import type { MarketListing } from '../../shared/markets';
import { listedPriceFor } from '../../shared/listed-prices';
import { marketAccountViews } from '../services/markets/accounts';
import { marketCatalog } from '../services/markets/registry';

// Serialize a service result as a pretty-printed JSON text block — the simplest
// MCP tool payload. (Dates become ISO strings via JSON.stringify.)
function json(data: unknown) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }],
  };
}

// Runs a cache-backed write (via a service fn that patches the portfolio/detail
// caches on success) and, when the registrar reports success, notifies open
// windows so an open Domains table reflects the change without a manual Sync.
// With `change`, a success also goes in the name's history, as the agent's.
// The raw OperationResult is returned so the caller sees the provider's message.
async function cachedWrite(
  op: () => Promise<OperationResult>,
  change?: { domain: string; accountId: string; change: SettingChange },
) {
  const result = await op();
  if (result.success && change)
    putEvents([
      changeEvent(change.domain, change.change, DomainEventSource.Agent, {
        accountId: change.accountId,
      }),
    ]);
  if (result.success) broadcastPortfolioChanged();
  return json(result);
}

// Runs a per-domain op through the shared dispatcher (services/domain-ops.ts) —
// the exact path the table's row controls use — so capability gating, cache
// patching, the window notification, and the history are identical (recorded
// as the agent's). Returns the provider's
// message plus the classified `status` (ok / failed / unsupported / …); `success`
// is kept for callers that only check a boolean.
async function domainOp(
  registrar: RegistrarName,
  domain: string,
  op: DomainOp,
  accountId?: string,
) {
  const r = await applyDomainOp(
    { registrar, domainName: domain, accountId },
    op,
    { source: DomainEventSource.Agent },
  );
  return json({
    accountId: r.target?.accountId ?? accountId,
    registrar,
    success: r.status === 'ok',
    status: r.status,
    message: r.message,
    // A reset to the registrar's default reports the hosts it read back.
    ...(op.kind === 'nameservers' && op.registrarDefault && r.patch?.nameservers
      ? { nameservers: r.patch.nameservers }
      : {}),
  });
}

// Resolves the registrar for a domain-scoped call. Returns `registrar` verbatim
// when given; otherwise looks the domain up in the cached portfolio. Throws a
// guiding error when the cache can't resolve it — unknown (so the caller can
// sync or pass it explicitly) or ambiguous (a stale cache listing it twice).
function resolveRegistrar(
  domainName: string,
  registrar?: RegistrarName,
  accountId?: string,
): RegistrarName {
  if (accountId && !registrar) return accountById(accountId).registrar;
  if (registrar) return registrar;
  const matches = findRegistrarsForDomain(domainName);
  if (matches.length === 1) return matches[0];
  if (matches.length === 0) {
    const key = toAscii(domainName);
    // An imported name isn't at any connected account.
    if (Object.hasOwn(getImportedDomains(), key)) {
      throw new Error(
        `"${domainName}" is an imported domain: none of your connected accounts reports it, so there's no registrar to act on. Connect the account that holds it and run portfolio_sync, or pass "registrar" if an account holds it but hasn't synced it yet.`,
      );
    }
    // A name that left your accounts is in Archive: syncing won't bring it
    // back, so say that instead.
    const o = ownershipByDomain(eventsFor(key), marketSales()).get(key);
    const row = o && archiveRows(new Map([[key, o]]), [], null)[0];
    const label = row && standingOf(row, o, cachedRegistered().get(key)).label;
    if (label) {
      throw new Error(
        `"${domainName}" is in Archive (${label}) and none of your accounts reports it, so there's no registrar to act on. Pass "registrar" if it's in an account DomBot doesn't sync. If it just came back to one of your accounts, run portfolio_sync.`,
      );
    }
    throw new Error(
      `"${domainName}" isn't in the cached portfolio, so its registrar can't be resolved automatically. Pass "registrar" explicitly, or run portfolio_sync if the domain was added recently.`,
    );
  }
  throw new Error(
    `"${domainName}" appears under multiple registrars in the cache (${matches.join(', ')}). Pass "registrar" to disambiguate; if it was transferred, run portfolio_sync to refresh.`,
  );
}

// ── shared parameter schemas ─────────────────────────────────────────────────
//
// Scope is encoded in the tool name prefix and its parameters:
//   portfolio_* → ()                    global / cross-registrar aggregate
//   registrar_* → (registrar)           one provider (registrar required)
//   domain_*    → (domain[, registrar]) one domain you own
//   folder_*    → ([folder])            DomBot's own folders; no registrar calls
// For domain_* tools the registrar is optional: omitted, it's resolved from the
// cached portfolio (you own the domain, so DomBot knows who holds it); pass it
// to skip the lookup, or to act on a name not yet in the cache. registrar_*
// tools still require it — there's no owned domain to resolve from.

const registrar = z
  .enum(registrarNames)
  .describe('Registrar id, e.g. "dynadot" or "godaddy".');

// For domain-scoped tools: the registrar is optional and resolved from the
// cached portfolio when omitted (you own the domain, so DomBot already knows who
// holds it). Pass it to skip the lookup, or for a domain not yet in the cache.
const optionalRegistrar = z
  .enum(registrarNames)
  .optional()
  .describe(
    'Registrar id holding this domain. Optional — resolved from your cached portfolio when omitted. Pass it to skip the lookup, or for a domain not yet synced into the cache.',
  );

const accountId = z
  .string()
  .min(1)
  .optional()
  .describe(
    'Stable account ID from registrar_list. Required when account selection is ambiguous; labels are not selectors.',
  );

const domain = z.string().describe('The domain name, e.g. example.com');

// Read tools that are cache-backed accept this to bypass the cache: fetch live
// and write the result through, so the next read is fresh.
const refreshParam = z
  .boolean()
  .optional()
  .describe('Bypass the cache: fetch live and refresh the cached value.');

// A registrant/admin/tech/billing contact (mirrors registrar-client's Contact).
const contact = z.object({
  firstName: z.string(),
  lastName: z.string(),
  organization: z.string().optional(),
  email: z.string(),
  phone: z.string().describe('International format, e.g. "+1.4805551234"'),
  fax: z.string().optional(),
  address1: z.string(),
  address2: z.string().optional(),
  city: z.string(),
  state: z.string().optional().describe('State/province/region; may be empty'),
  postalCode: z.string(),
  country: z.string().describe('ISO 3166-1 alpha-2 country code, e.g. "US"'),
});

// The four contact roles on a domain; registrant is the legal owner.
const contactSet = z.object({
  registrant: contact.optional(),
  admin: contact.optional(),
  tech: contact.optional(),
  billing: contact.optional(),
});
const CONTACT_ROLES = ['registrant', 'admin', 'tech', 'billing'] as const;

// A single DNS record in provider-agnostic form.
const dnsRecord = z.object({
  type: z
    .string()
    .describe(
      'Record type, uppercased: A, AAAA, CNAME, MX, TXT, NS, SRV, CAA…',
    ),
  name: z
    .string()
    .describe('Host relative to the zone apex; "@" denotes the apex.'),
  value: z.string().describe('Record data (IP, target host, text, …).'),
  ttl: z.number().int().optional().describe('Time-to-live in seconds.'),
  priority: z.number().int().optional().describe('Priority, for MX and SRV.'),
  weight: z.number().int().optional().describe('Weight, SRV only.'),
  port: z.number().int().optional().describe('Port, SRV only.'),
});

// An alias-style email forward: mail to `alias`@domain redirects to `forwardTo`
// (redirect only — no mailbox is provisioned).
const emailForward = z.object({
  alias: z
    .string()
    .describe(
      'Local part at the domain, e.g. "hello" for hello@example.com. "@" or "*" is a catch-all, where the registrar supports it.',
    ),
  forwardTo: z
    .string()
    .describe('The destination address mail is forwarded to.'),
});

// A URL/domain forward: requests to `host` at the domain redirect to `url`. The
// `masked` type is read-only (get can report it; set rejects it), so the set
// schema offers only the two real redirect styles.
const domainForward = z.object({
  host: z
    .string()
    .describe(
      'Source host relative to the apex; "@" is the apex, "www" the www subdomain.',
    ),
  url: z.string().describe('The destination URL requests are redirected to.'),
  type: z
    .enum(['temporary', 'permanent'])
    .describe(
      'Redirect style: "temporary" (302) or "permanent" (301). Both show the destination URL in the address bar.',
    ),
  https: z
    .enum(['off', 'on', 'only'])
    .optional()
    .describe(
      'Whether the SOURCE host answers on HTTPS: "off" (HTTP only), "on" (HTTP and HTTPS), "only" (HTTPS, redirecting HTTP to it). The destination scheme is part of `url`. Omit it to keep the rule\'s current mode (or the registrar default for a new rule). Only Gandi lets you choose; Cloudflare accepts "on" (always on); other registrars reject a value. On Gandi, turning HTTPS on can leave the forward unreachable until its certificate is issued.',
    ),
});

// Consent to a registrar's registration/transfer agreements, where required
// (e.g. GoDaddy). The provider fetches the agreement docs itself; the caller
// only affirms who consented.
const consent = z.object({
  agreedBy: z
    .string()
    .describe(
      'Identifier of the consenting party; registrars that record it expect the user’s IP (e.g. GoDaddy).',
    ),
  agreedAt: z
    .string()
    .optional()
    .describe('ISO 8601 timestamp of consent; defaults to now.'),
});

// Input for registering a new domain. A registrant contact is always required.
const registerInput = z.object({
  years: z
    .number()
    .int()
    .positive()
    .optional()
    .describe('Registration length in years (defaults to 1).'),
  contacts: contactSet
    .extend({ registrant: contact })
    .describe('Contacts for the registration; a registrant is required.'),
  nameservers: z
    .array(z.string())
    .optional()
    .describe('Initial nameservers; omit to use the registrar’s defaults.'),
  privacy: z
    .boolean()
    .optional()
    .describe('Enable WHOIS privacy, where supported.'),
  autoRenew: z.boolean().optional().describe('Enable auto-renew.'),
  consent: consent.optional(),
});

// Input for transferring a domain in. The EPP/auth code is always required.
const transferInput = z.object({
  authCode: z
    .string()
    .describe('The EPP/authorization code from the current registrar.'),
  years: z
    .number()
    .int()
    .positive()
    .optional()
    .describe('Registration length to add on transfer, in years.'),
  contacts: contactSet
    .optional()
    .describe('Contacts, where the registrar requires them.'),
  consent: consent.optional(),
  privacy: z.boolean().optional().describe('Enable WHOIS privacy on transfer.'),
  autoRenew: z.boolean().optional().describe('Enable auto-renew on transfer.'),
});

// ── portfolio_query ──────────────────────────────────────────────────────────
//
// Reads the *cached* portfolio (assembled from the per-registrar sync slices,
// merged with any cached per-domain detail) rather than hitting every registrar
// live — the whole portfolio can be 10k+ domains. `refresh` re-syncs first for a
// caller that needs fresh data.

const querySort = z
  .enum([
    'domainName',
    'registrar',
    'expirationDate',
    'createdDate',
    'renewalPrice',
  ])
  .describe(
    'Field to sort by (default expirationDate). renewalPrice compares the estimated amounts as numbers, whatever their currency; names with no estimate sort last.',
  );

// Shared filter/sort/page params for portfolio_query. Every filter is optional
// and ANDed together; an omitted filter doesn't constrain the results.
const queryShape = {
  ownership: z
    .enum(['owned', 'archive', 'all'])
    .optional()
    .describe(
      'Which names to cover, like the Domains page’s Owned / Archive switch (default "owned"). "owned": names you hold, including ones whose auto-renew is off and ones you sold that the buyer hasn’t taken yet. "archive": names you no longer have; rows say why in `archiveLabel` (sold, deleted, expired, dropped, or removed). "all": both.',
    ),
  accountId,
  registrar: registrar.optional().describe('Only this registrar.'),
  source: z
    .enum(['registrar', 'imported'])
    .optional()
    .describe(
      'Only synced names ("registrar") or only imported ones ("imported": added from a file or by name, and no connected account reports them).',
    ),
  tld: z
    .string()
    .optional()
    .describe('Only this TLD, e.g. "com" or ".com" (no leading dot needed).'),
  folder: z
    .string()
    .optional()
    .describe(
      'Only domains in this folder — a folder name or id. Unknown folder → no rows.',
    ),
  nameContains: z
    .string()
    .optional()
    .describe(
      'Only domains whose name contains this substring (case-insensitive).',
    ),
  nameserverContains: z
    .string()
    .optional()
    .describe(
      'Only domains with a nameserver containing this substring (case-insensitive). Needs the domain enriched with detail; un-enriched domains without list nameservers are excluded.',
    ),
  listedOn: z
    .enum(['afternic', 'atom', 'dynadot', 'sedo', 'spaceship'])
    .optional()
    .describe(
      'Only names listed on this market (any listing status), as of the last market_sync.',
    ),
  notListedOn: z
    .enum(['afternic', 'atom', 'dynadot', 'sedo', 'spaceship'])
    .optional()
    .describe(
      'Only names not listed on this market: the ones you could list there.',
    ),
  askingPrice: z
    .array(z.enum(['forSale', 'bin', 'minOffer', 'floor', 'none']))
    .optional()
    .describe(
      'Only names whose asking price (set in DomBot) has any of these: `forSale` (any of a BIN price, minimum offer or floor price), `bin` (a BIN price), `minOffer` (a minimum offer), `floor` (a floor price, never shown to buyers), `none` (none of them, so not for sale).',
    ),
  binMin: z
    .number()
    .int()
    .nonnegative()
    .optional()
    .describe(
      'Only names with a BIN price of at least this whole amount (no price → excluded).',
    ),
  binMax: z
    .number()
    .int()
    .nonnegative()
    .optional()
    .describe(
      'Only names with a BIN price of at most this whole amount (no price → excluded).',
    ),
  minOfferMin: z
    .number()
    .int()
    .nonnegative()
    .optional()
    .describe(
      'Only names with a minimum offer of at least this whole amount (no minimum offer → excluded).',
    ),
  minOfferMax: z
    .number()
    .int()
    .nonnegative()
    .optional()
    .describe(
      'Only names with a minimum offer of at most this whole amount (no minimum offer → excluded).',
    ),
  floorMin: z
    .number()
    .int()
    .nonnegative()
    .optional()
    .describe(
      'Only names with a floor price of at least this whole amount (no floor price → excluded).',
    ),
  floorMax: z
    .number()
    .int()
    .nonnegative()
    .optional()
    .describe(
      'Only names with a floor price of at most this whole amount (no floor price → excluded).',
    ),
  priceCurrency: z
    .string()
    .length(3)
    .optional()
    .describe(
      'With the BIN price, minimum offer and floor bounds: only match asking prices in this currency code, e.g. "USD". Amounts are never converted; without it, each name’s amount is compared in its own currency.',
    ),
  autoRenew: z.boolean().optional().describe('Filter by auto-renew on/off.'),
  locked: z.boolean().optional().describe('Filter by transfer lock on/off.'),
  privacy: z.boolean().optional().describe('Filter by WHOIS privacy on/off.'),
  status: z
    .string()
    .optional()
    .describe(
      'Only domains whose status contains this text (case-insensitive), e.g. "expired".',
    ),
  expiresBefore: z
    .string()
    .optional()
    .describe(
      'Only domains expiring before this date (ISO 8601). Excludes domains with no known expiry.',
    ),
  expiresAfter: z
    .string()
    .optional()
    .describe(
      'Only domains expiring on/after this date (ISO 8601). Excludes domains with no known expiry.',
    ),
  expiringWithinDays: z
    .number()
    .int()
    .positive()
    .optional()
    .describe(
      'Only domains expiring within this many days from now (includes already-expired). Excludes domains with no known expiry.',
    ),
  sort: querySort.optional(),
  order: z
    .enum(['asc', 'desc'])
    .optional()
    .describe('Sort direction (default asc). Null dates always sort last.'),
  limit: z
    .number()
    .int()
    .positive()
    .max(MAX_LIMIT)
    .optional()
    .describe(
      `Max rows to return (default ${DEFAULT_LIMIT}, max ${MAX_LIMIT}).`,
    ),
  offset: z
    .number()
    .int()
    .nonnegative()
    .optional()
    .describe('Rows to skip, for paging (default 0).'),
};

/** Gathers the cache reads and runs the pure query logic (filter/sort/page). */
function runQuery(args: QueryArgs): QueryResult {
  const { domains, fetchedAt, registrars, errors } = getMergedPortfolio();
  const { folders, assignments } = getFolders();
  const ownership = ownershipByDomain(listEvents(), marketSales());
  // As on the Domains page: synced names, then imported names no account
  // reports, then names in Archive that neither covers (from the event log).
  const listed = [...domains, ...importedRows(getImportedDomains(), domains)];
  const meta = getRegistrarMetadata();
  return queryPortfolio(
    [...listed, ...archiveRows(ownership, listed, meta)],
    folders,
    assignments,
    { fetchedAt, registrars, errors, staleAccounts: staleAccounts(meta) },
    args,
    ownership,
    {
      purchases: getPurchases(),
      listPrices: getListPrices(),
      pricing: getPortfolioPricing(),
      registered: cachedRegistered(),
      listedMarkets:
        args.listedOn || args.notListedOn ? listedMarkets() : undefined,
    },
  );
}

/** Each listed name's markets, from the last market sync. */
function listedMarkets(): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const l of marketListings()) {
    const set = out.get(l.name) ?? new Set<string>();
    set.add(l.market);
    out.set(l.name, set);
  }
  return out;
}

/** Compact per-registrar sync status for the sync tools: what synced, how many
 *  domains it holds, when, and any per-registrar error, plus the aggregate
 *  freshness. Derives the per-registrar counts from the cache metadata. */
function syncSummary(portfolio: Portfolio) {
  const meta = getRegistrarMetadata();
  const registrars = meta
    .filter((r) => r.configured && r.enabled)
    .map((r) => ({
      registrar: r.name,
      accountId: r.accountId,
      accountLabel: r.accountLabel,
      ...r.sync,
    }));
  const stale = staleAccounts(meta);
  return {
    total: portfolio.domains.length,
    fetchedAt: portfolio.fetchedAt,
    stale: isStaleAt(portfolio.fetchedAt) || stale.length > 0,
    staleAccounts: stale,
    registrars,
    errors: portfolio.errors,
  };
}

// ── folders ──────────────────────────────────────────────────────────────────
//
// Folders are DomBot-local (services/folders.ts, the same store Settings →
// Folders and the Domains table write), so these tools never reach a registrar.
// A folder is named by its name or id. Names are matched case-insensitively,
// so the tools keep them unique.

const folderParam = z
  .string()
  .min(1)
  .describe('A folder name or id, as folder_list reports it.');

// Same limits as the app's folder form (api/schemas.ts folderInput).
const folderName = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .describe('The folder name, unique among your folders (case-insensitive).');

type FolderRef = { id: string; name: string };

/** The folder with this id, or null. */
function folderById(id: string | null | undefined): FolderRef | null {
  if (!id) return null;
  const folder = getFolders().folders.find((f) => f.id === id);
  return folder ? { id: folder.id, name: folder.name } : null;
}

/** The folder a name or id names, or a guiding error. */
function resolveFolder(param: string): FolderRef {
  const folder = folderById(resolveFolderId(param, getFolders().folders));
  if (!folder) {
    throw new Error(
      `No folder named "${param}". Call folder_list for your folders' names and ids, or folder_create to make it.`,
    );
  }
  return folder;
}

/** Throws when `name` would collide with another folder. */
function assertFolderNameFree(name: string, exceptId?: string): void {
  const lower = name.toLowerCase();
  const clash = getFolders().folders.find(
    (f) => f.id !== exceptId && f.name.toLowerCase() === lower,
  );
  if (clash) {
    throw new Error(`A folder named "${clash.name}" already exists.`);
  }
}

/** Domains assigned to each folder id. */
function folderCounts(assignments: Record<string, string>) {
  const counts: Record<string, number> = {};
  for (const id of Object.values(assignments))
    counts[id] = (counts[id] ?? 0) + 1;
  return counts;
}

/** A write to DomBot's own data (folders, notes, prices, history). It doesn't
 *  touch the portfolio cache, but the same event tells an open window to
 *  re-read it all (store/app.ts applyPortfolioCacheUpdate). */
function localWrite<T>(result: T) {
  broadcastPortfolioChanged();
  return json(result);
}

/** The normalized name, or an error when DomBot doesn't know it: not synced,
 *  not imported, and with no history. */
/** Whether DomBot knows `key`: a registrar holds it, you imported it, or it has history. */
function inPortfolio(key: string): boolean {
  return (
    getMergedPortfolio().domains.some((d) => toAscii(d.domainName) === key) ||
    Object.hasOwn(getImportedDomains(), key) ||
    eventsFor(key).length > 0
  );
}

function assertInPortfolio(domain: string): string {
  const key = assertDomainName(domain);
  if (!inPortfolio(key)) {
    throw new Error(
      `"${domain}" isn't in your portfolio. Run portfolio_sync if it was added recently.`,
    );
  }
  return key;
}

/** A name's Owned / Archive state, as portfolio_query rows report it. */
function ownershipOf(key: string) {
  const o = ownershipByDomain(eventsFor(key), marketSales()).get(key);
  const { domains } = getMergedPortfolio();
  const listed = [...domains, ...importedRows(getImportedDomains(), domains)];
  const row =
    listed.find((d) => toAscii(d.domainName) === key) ??
    (o ? archiveRows(new Map([[key, o]]), listed, null)[0] : undefined);
  const s = row
    ? standingOf(row, o, cachedRegistered().get(key))
    : { archived: false, label: null, salePending: false };
  return {
    ownership: s.archived ? ('archive' as const) : ('owned' as const),
    archiveLabel: s.label,
    salePending: s.salePending,
  };
}

/** A name's purchase and sale, as portfolio_query rows report them. */
function moneyOf(key: string) {
  const p = getPurchases()[key];
  return {
    paid:
      p && (p.purchaseType || p.purchaseDate || p.amount)
        ? {
            date: p.purchaseDate,
            amount: p.amount,
            currency: p.currency,
            kind: p.purchaseType ?? 'purchased',
          }
        : null,
    sold:
      p && (p.saleDate || p.saleAmount)
        ? {
            date: p.saleDate ?? null,
            amount: p.saleAmount ?? null,
            currency: p.saleCurrency ?? null,
            fees: p.saleFees ?? null,
          }
        : null,
  };
}

/** Registrar and market accounts whose last sync failed, for the
 *  needs-review list (as the bell's syncProblems). */
function syncFailures(): SyncFailure[] {
  return [
    ...getRegistrarMetadata()
      .filter((r) => r.configured && r.enabled && r.sync.lastError)
      .map((r) => ({
        accountId: r.accountId ?? r.name,
        account: r.accountLabel ?? r.name,
        message: r.sync.lastError!,
        at: r.sync.lastErrorAt,
      })),
    ...marketSyncFailures(marketAccountViews(), marketCatalog()),
  ];
}

/** Which currencies an amount may be in, for each tool that takes one. */
const CURRENCY_HELP =
  'One of the 30 currencies DomBot converts, the European Central Bank’s reference currencies (USD, EUR, GBP, JPY, CAD, AUD and others); an amount already stored in another currency may keep it.';

const resolvesParam = z
  .string()
  .max(40)
  .optional()
  .describe(
    'The id of the open alert this answers (from portfolio_alerts or domain_history), which closes it.',
  );

/**
 * Registers the MCP portfolio tools. Each calls into the shared `services/`
 * layer — the same lower-level core the UI's IPC handlers use — and shapes its
 * own output. Tools group by scope prefix (portfolio / registrar / domain / folder).
 */
export function registerTools(server: McpServer): void {
  // ── Portfolio / account (no scope params) ──────────────────────────────────

  server.registerTool(
    'registrar_list',
    {
      title: 'List registrars',
      description:
        'List every built-in registrar id, which have credentials configured, and which are active (configured and enabled). A disabled registrar keeps its credentials but does not sync or contribute domains.',
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    async () =>
      json({
        all: registrarNames,
        accounts: getRegistrarMetadata().map((r) => ({
          accountId: r.accountId,
          registrar: r.name,
          label: r.accountLabel,
          configured: r.configured,
          enabled: r.enabled,
          // Whether its API traffic goes through the fixed IP proxy. Never the
          // proxy's address or credentials.
          proxy: Boolean(r.proxy),
          sync: r.sync,
        })),
        configured: getConfiguredRegistrars(),
        active: getActiveRegistrars(),
      }),
  );

  server.registerTool(
    'portfolio_query',
    {
      title: 'Query portfolio',
      description:
        'List, search, and filter your whole portfolio — every configured registrar plus the names you imported — the primary way to read the portfolio. Covers the names you own by default; pass `ownership` for Archive (names you no longer have) or both. To let a name go, turn its auto-renew off with domain_set_autorenew; nothing you hold goes to Archive by hand. Filter by registrar, source (synced or imported), TLD, folder, name, nameserver, market listing, asking price (for sale or not, BIN price, minimum offer and floor, with ranges), auto-renew/lock/privacy, status, and expiry (before/after a date or within N days); sort (including by estimated renewal price) and page the results. With no filters it returns every name you own (paged), so use it as a plain list too. Each row says `ownership` (owned/archive), `archiveLabel` (sold, deleted: the lookup says nobody holds it, expired: it left after expiry, dropped: it left early and you marked it dropped, or removed: it left early with no sale, the one to review), `expiring` (owned, auto-renew off, expiring within 30 days), `salePending` (a sale recorded on a name you still hold), `source` (`imported`: no connected account reports it), and `inAccount` (false for an imported name or an Archive name no account reports — the registrar-backed domain_* tools can’t act on those). Rows also carry what DomBot keeps per name: `paid` (date, amount, currency, registered or purchased), `sold`, `notes`, `askingPrice` (BIN price, minimum offer, floor), and `renewalPrice` (DomBot’s yearly estimate and its source, as domain_renewal_price). Reads the local cache only — no registrar calls; run portfolio_sync first (or whenever this reports stale:true or an empty result) to refresh it. Returns { total, fetchedAt, stale, staleAccounts, registrars, errors, rows }: `total` is the full match count before paging (page with `limit`/`offset`); `errors` lists any registrar whose sync failed, so a non-empty `errors` means the result may be incomplete; `staleAccounts` lists accounts whose own last sync is old even if another synced since (`stale` is true then too — registrar_sync just those, or portfolio_sync). Rows carry only the fields you need — call domain_get for a single domain’s full record.',
      inputSchema: queryShape,
      annotations: { readOnlyHint: true },
    },
    async (args) => json(runQuery(args)),
  );

  server.registerTool(
    'portfolio_sync',
    {
      title: 'Sync portfolio',
      description:
        'Re-sync every configured registrar and refresh the local cache that portfolio_query and the domain_* reads serve from. A live network pass across all registrars — call it to pull fresh data (e.g. on first use, or when portfolio_query reports stale:true or comes back empty), then read with portfolio_query. Returns a per-registrar summary: domain counts, last-synced times, and any sync errors.',
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    async () => {
      const portfolio = await getPortfolio(true);
      broadcastPortfolioChanged();
      return json(syncSummary(portfolio));
    },
  );

  // ── Folders (DomBot-local; no registrar calls) ─────────────────────────────

  server.registerTool(
    'folder_list',
    {
      title: 'List folders',
      description:
        'List your folders — DomBot’s own groupings of domains, as in Settings → Folders — in the order the app shows them, with each one’s id, name, description, color, and how many domains it holds. Use a folder’s name or id with folder_rename, folder_delete, domain_set_folder, and portfolio_query’s `folder` filter.',
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    async () => {
      const { folders, assignments } = getFolders();
      const counts = folderCounts(assignments);
      return json({
        folders: [
          ...folders.map((f) => ({
            id: f.id,
            name: f.name,
            description: f.description,
            color: f.color,
            domainCount: counts[f.id] ?? 0,
          })),
        ],
      });
    },
  );

  server.registerTool(
    'folder_create',
    {
      title: 'Create a folder',
      description:
        'Create a folder to group domains in. The name must not match an existing folder (case-insensitive). Returns the new folder with its id; assign domains to it with domain_set_folder.',
      inputSchema: {
        name: folderName,
        description: z
          .string()
          .max(500)
          .optional()
          .describe('A short description (default none).'),
        color: z
          .enum(FOLDER_COLORS as [FolderColor, ...FolderColor[]])
          .optional()
          .describe('The folder’s color in the app (default "blue").'),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
      },
    },
    async ({ name, description, color }) => {
      assertFolderNameFree(name);
      const folder = createFolder({
        name,
        description: description?.trim() ?? '',
        color: color ?? 'blue',
      });
      return localWrite({ ...folder, domainCount: 0 });
    },
  );

  server.registerTool(
    'folder_rename',
    {
      title: 'Rename a folder',
      description:
        'Rename a folder. Its domains stay in it. The new name must not match another folder (case-insensitive).',
      inputSchema: { folder: folderParam, name: folderName },
      annotations: { readOnlyHint: false, idempotentHint: true },
    },
    async ({ folder, name }) => {
      const target = resolveFolder(folder);
      assertFolderNameFree(name, target.id);
      updateFolder(target.id, { name });
      return localWrite({ id: target.id, name, previousName: target.name });
    },
  );

  server.registerTool(
    'folder_order_set',
    {
      title: 'Reorder folders',
      description:
        'Set the order folders show in, everywhere the app lists them (Settings → Folders, the Folder filter and menus, folder_list). Pass folders by name or id in the order you want; any you leave out keep their order after them. Returns the new order.',
      inputSchema: {
        folders: z
          .array(folderParam)
          .min(1)
          .describe('Folders in the order you want them, first to last.'),
      },
      annotations: { readOnlyHint: false, idempotentHint: true },
    },
    async ({ folders }) => {
      const ids = folders.map((f) => resolveFolder(f).id);
      reorderFolders([...new Set(ids)]);
      return localWrite({
        folders: getFolders().folders.map((f) => ({ id: f.id, name: f.name })),
      });
    },
  );

  server.registerTool(
    'folder_delete',
    {
      title: 'Delete a folder',
      description:
        'Delete a folder. Its domains aren’t deleted or changed at any registrar — they just go back to no folder. Returns how many domains were unassigned.',
      inputSchema: { folder: folderParam },
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
      },
    },
    async ({ folder }) => {
      const target = resolveFolder(folder);
      const unassigned = folderCounts(getFolders().assignments)[target.id] ?? 0;
      deleteFolder(target.id);
      return localWrite({ ...target, deleted: true, unassigned });
    },
  );

  server.registerTool(
    'portfolio_alerts',
    {
      title: 'List alerts',
      description:
        'What’s new, as the app’s bell shows it: registrar or market accounts whose last sync failed (`sync-error`), names that left an account (`departure`: did you sell it?), and names that arrived (`arrival`: what did you pay?) that nobody has answered or dismissed yet. Most severe first, then newest. With `needsReview: true`, instead every arrival and departure the Activity page’s Needs review lists: the new ones, and the dismissed ones still missing their money (`dismissed: true`); no sync errors. Answer a departure with domain_sale_set and an arrival with domain_purchase_set (`kind` registered or purchased), passing the alert’s `eventId` as `resolves`; mark a departure that brought no money dropped, or dismiss alerts, with portfolio_alert_dismiss. A sync error clears on the account’s next good sync. Local — no registrar calls. Returns { total, counts, alerts }: `total` counts the matching alerts before paging, `counts` every alert listed by kind.',
      inputSchema: {
        needsReview: z
          .boolean()
          .optional()
          .describe(
            'true: every arrival and departure still missing its money, dismissed or not (default false: what’s new).',
          ),
        kind: z
          .enum(['sync-error', 'departure', 'arrival'])
          .optional()
          .describe('Only this kind of alert.'),
        limit: z
          .number()
          .int()
          .positive()
          .max(MAX_LIMIT)
          .optional()
          .describe(
            `Max alerts to return (default ${DEFAULT_LIMIT}, max ${MAX_LIMIT}).`,
          ),
        offset: z
          .number()
          .int()
          .nonnegative()
          .optional()
          .describe('Alerts to skip, for paging (default 0).'),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ needsReview, kind, limit, offset }) => {
      const all = needsReview
        ? reviewAlerts(listEvents())
        : notifications(listEvents(), syncFailures());
      const counts = { 'sync-error': 0, departure: 0, arrival: 0 };
      for (const n of all) counts[n.kind] += 1;
      const matching = kind ? all.filter((n) => n.kind === kind) : all;
      const start = offset ?? 0;
      return json({
        total: matching.length,
        counts,
        alerts: matching.slice(start, start + (limit ?? DEFAULT_LIMIT)),
      });
    },
  );

  server.registerTool(
    'portfolio_alert_dismiss',
    {
      title: 'Dismiss alerts',
      description:
        'Dismiss sync alerts ("added" or "removed") without recording anything, as the app’s Dismiss does, or bring them back with `dismissed: false`. A dismissed alert is no longer new, but stays in Needs review until its money is recorded. With `dropped: true`, instead mark departures dropped, as the app’s Mark dropped does: the name left and no money came back (let go early, or moved to a registrar DomBot doesn’t sync). That answers it for good and gives it Archive’s Dropped label; `dropped: false` undoes it. Takes alert ids (`eventId`) from portfolio_alerts or domain_history; ids that aren’t alerts (or, for `dropped`, departures) are skipped. A sync error can’t be dismissed. Local — no registrar calls. Returns which of the ids are still new.',
      inputSchema: {
        alertIds: z
          .array(z.string().max(40))
          .min(1)
          .max(5000)
          .describe('Alert (event) ids.'),
        dismissed: z
          .boolean()
          .optional()
          .describe('false brings them back (default true).'),
        dropped: z
          .boolean()
          .optional()
          .describe(
            'true marks departures dropped instead of dismissing; false undoes it.',
          ),
      },
      annotations: { readOnlyHint: false, idempotentHint: true },
    },
    async ({ alertIds, dismissed, dropped }) => {
      if (dropped !== undefined) setDeparturesDropped(alertIds, dropped);
      else setAlertsDismissed(alertIds, dismissed ?? true);
      const open = new Set(
        notifications(listEvents(), []).map((n) => n.eventId),
      );
      return localWrite({
        ...(dropped !== undefined
          ? { dropped }
          : { dismissed: dismissed ?? true }),
        stillOpen: alertIds.filter((id) => open.has(id)),
      });
    },
  );

  // ── Registrar-level (registrar required) ───────────────────────────────────

  server.registerTool(
    'registrar_test',
    {
      title: 'Test registrar connection',
      description:
        'At one registrar: verify the configured credentials work (a connection test).',
      inputSchema: { accountId, registrar },
      annotations: { readOnlyHint: true },
    },
    async ({ accountId, registrar }) =>
      json(await getRegistrarClient(registrar, accountId).testConnection()),
  );

  server.registerTool(
    'registrar_domains',
    {
      title: 'List a registrar’s domains',
      description: 'At one registrar: list every domain in the account.',
      inputSchema: { accountId, registrar },
      annotations: { readOnlyHint: true },
    },
    async ({ accountId, registrar }) => {
      const account = resolveAccount(registrar, accountId);
      const domains = await getRegistrarClient(
        registrar,
        account.id,
      ).listDomains();
      return json(
        domains.map((d) => ({
          ...d,
          registrar,
          accountId: account.id,
          accountLabel: account.label,
        })),
      );
    },
  );

  server.registerTool(
    'registrar_sync',
    {
      title: 'Sync a registrar',
      description:
        'Re-sync one registrar’s domains into the local cache — a targeted refresh (e.g. after registering a domain, or when just one registrar is stale) that avoids a full portfolio_sync. Returns the same per-registrar summary as portfolio_sync.',
      inputSchema: { accountId, registrar },
      annotations: { readOnlyHint: true },
    },
    async ({ accountId, registrar }) => {
      const portfolio = await syncRegistrar(registrar, accountId);
      broadcastPortfolioChanged();
      return json(syncSummary(portfolio));
    },
  );

  server.registerTool(
    'registrar_set_enabled',
    {
      title: 'Enable or disable a registrar account',
      description:
        'Turn one registrar account on or off, as the app’s Enable/Disable. A disabled account keeps its credentials but doesn’t sync, and its names drop out of portfolio_query until it’s enabled again; enabling syncs it right away. Credentials and accounts themselves are managed in the app only. Returns the account and enabled state, plus the same per-registrar summary as portfolio_sync.',
      inputSchema: {
        accountId,
        registrar,
        enabled: z.boolean().describe('true to enable, false to disable'),
      },
      annotations: { readOnlyHint: false, idempotentHint: true },
    },
    async ({ accountId, registrar, enabled }) => {
      const account = resolveAccount(registrar, accountId);
      const portfolio = await setRegistrarEnabledCached(
        registrar,
        enabled,
        account.id,
      );
      broadcastPortfolioChanged();
      return json({
        accountId: account.id,
        registrar,
        enabled,
        ...syncSummary(portfolio),
      });
    },
  );

  server.registerTool(
    'registrar_check_availability',
    {
      title: 'Check domain availability',
      description:
        'At one registrar: check whether one or more domains are available to register.',
      inputSchema: {
        accountId,
        registrar,
        domains: z
          .array(z.string())
          .min(1)
          .describe(
            'Domain names to check, e.g. ["example.com", "example.net"]',
          ),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ accountId, registrar, domains }) =>
      json(
        await getRegistrarClient(registrar, accountId).checkAvailability(
          domains,
        ),
      ),
  );

  server.registerTool(
    'registrar_pricing',
    {
      title: 'Get TLD pricing',
      description:
        'At one registrar: look up live registration/renewal/transfer pricing for a TLD (or a specific domain). This is the registrar’s own quote — for DomBot’s estimated renewal price use domain_renewal_price.',
      inputSchema: {
        accountId,
        registrar,
        tld: z
          .string()
          .describe('A TLD ("com") or a full domain ("example.com").'),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ accountId, registrar, tld }) =>
      json(await getRegistrarClient(registrar, accountId).getPricing(tld)),
  );

  server.registerTool(
    'registrar_register_domain',
    {
      title: 'Register a domain',
      description:
        'At one registrar: register a new domain. This creates a registration and costs money.',
      inputSchema: { accountId, registrar, domain, input: registerInput },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
      },
    },
    async ({ accountId, registrar, domain, input }) =>
      cachedWrite(() =>
        registerDomainCached(
          registrar,
          domain,
          input,
          resolveAccount(registrar, accountId).id,
        ),
      ),
  );

  server.registerTool(
    'registrar_transfer_domain',
    {
      title: 'Transfer a domain in',
      description:
        'At one registrar: transfer a domain in using its EPP/auth code. This costs money.',
      inputSchema: { accountId, registrar, domain, input: transferInput },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
      },
    },
    async ({ accountId, registrar, domain, input }) =>
      json(
        await getRegistrarClient(registrar, accountId).transferIn(
          domain,
          input,
        ),
      ),
  );

  // ── Domain-level (domain required; registrar auto-resolved from cache) ──────

  server.registerTool(
    'domain_get',
    {
      title: 'Get domain',
      description:
        'For a single domain: its full record — status, creation/expiration dates, auto-renew, transfer lock, WHOIS privacy, and nameservers. Served from the local detail cache when fresh; otherwise fetched live and written through. Pass `refresh` to force a live fetch.',
      inputSchema: {
        accountId,
        registrar: optionalRegistrar,
        domain,
        refresh: refreshParam,
      },
      annotations: { readOnlyHint: true },
    },
    async ({ accountId, registrar, domain, refresh }) => {
      const r = resolveRegistrar(domain, registrar, accountId);
      const account = resolveDomainAccount(r, domain, accountId);
      const detail = await getDomainDetail(
        r,
        domain,
        refresh ?? false,
        account.id,
      );
      // getDomainDetail returns null only when neither the registrar nor the
      // registry could resolve anything — fall back to a live getDomain so the
      // error (or record) still comes from the provider. Detail goes over the
      // synced row, which holds what the detail call can't read (Namecheap's
      // auto-renew).
      const key = toAscii(domain);
      const row = getMergedPortfolio().domains.find(
        (d) => d.accountId === account.id && toAscii(d.domainName) === key,
      );
      return json({
        ...(row ?? {}),
        ...(detail ??
          (await getRegistrarClient(r, account.id).getDomain(domain))),
        registrar: r,
        accountId: account.id,
        accountLabel: account.label,
        capitalization: domainSpelling(key),
      });
    },
  );

  server.registerTool(
    'domain_set_folder',
    {
      title: 'Set a domain’s folder',
      description:
        'For a single domain: put it in a folder (by name or id), or pass `folder: null` to take it out of its folder. A domain is in at most one folder, so this replaces any current one. DomBot-local — no registrar call. The domain must be in your portfolio (owned or Archive); run portfolio_sync if it was added recently.',
      inputSchema: {
        domain,
        folder: folderParam
          .nullable()
          .describe(
            'A folder name or id from folder_list, or null for no folder.',
          ),
      },
      annotations: { readOnlyHint: false, idempotentHint: true },
    },
    async ({ domain, folder }) => {
      const key = assertInPortfolio(domain);
      const previous = folderById(getFolders().assignments[key]);
      const target = folder === null ? null : resolveFolder(folder);
      assignFolder(key, target?.id ?? null);
      return localWrite({ domain: key, folder: target, previous });
    },
  );

  server.registerTool(
    'domain_note_set',
    {
      title: 'Set a domain’s note',
      description:
        'For a single domain: replace your note on it (the Domains table’s Notes). An empty string deletes it. DomBot-local — no registrar call. Works for synced, imported, and Archive names.',
      inputSchema: {
        domain,
        notes: z
          .string()
          .max(4000)
          .describe(
            'The whole note, replacing the current one; "" deletes it.',
          ),
      },
      annotations: { readOnlyHint: false, idempotentHint: true },
    },
    async ({ domain, notes }) => {
      const key = assertInPortfolio(domain);
      const saved = setNotes(key, notes);
      return localWrite({ domain: key, notes: saved?.notes || null });
    },
  );

  server.registerTool(
    'domain_capitalization_set',
    {
      title: 'Set a domain’s capitalization',
      description:
        'For a single domain: set how DomBot shows the name, e.g. "DomBot.ai" for dombot.ai. Only which letters are capitals can change. null or the plain lowercase name clears it. Works for synced, imported, and Archive names. Sent as the display name to markets that show one (Afternic, SellerHub) where the name is listed; registrars are never changed. Returns any market listing that refused it.',
      inputSchema: {
        domain,
        capitalization: z
          .string()
          .max(300)
          .nullable()
          .describe('The name with the capitals you want; null clears it.'),
      },
      annotations: { readOnlyHint: false, idempotentHint: true },
    },
    async ({ domain, capitalization }) => {
      const key = assertInPortfolio(domain);
      setDomainSpellings([{ domainName: key, spelling: capitalization }]);
      // Even when unchanged: setting it again retries a market that refused.
      const marketErrors = await pushSpellings([key]);
      return localWrite({
        domain: key,
        capitalization: domainSpelling(key),
        marketErrors,
      });
    },
  );

  server.registerTool(
    'domain_asking_price_set',
    {
      title: 'Set a domain’s asking price',
      description:
        'For a single domain: replace your asking price — the BIN (buy-it-now) price, the minimum offer you’ll consider, and your floor (the lowest you’d accept, never shown to buyers). Any of the three left out or null is cleared; all three null removes the asking price. Amounts are decimals in `currency`, e.g. "2500". DomBot-local — no registrar or marketplace call.',
      inputSchema: {
        domain,
        amount: z
          .string()
          .max(40)
          .nullable()
          .optional()
          .describe('The BIN price, e.g. "2500".'),
        minOffer: z
          .string()
          .max(40)
          .nullable()
          .optional()
          .describe(
            'The lowest offer you’ll consider; not above the BIN price.',
          ),
        floor: z
          .string()
          .max(40)
          .nullable()
          .optional()
          .describe('The lowest price you’d accept; not above the BIN price.'),
        currency: z
          .string()
          .max(10)
          .optional()
          .describe(
            `ISO 4217 code, e.g. "USD". Required unless clearing. ${CURRENCY_HELP}`,
          ),
      },
      annotations: { readOnlyHint: false, idempotentHint: true },
    },
    async ({ domain, amount, minOffer, floor, currency }) => {
      const key = assertInPortfolio(domain);
      setListPrices([
        {
          domainName: key,
          amount: amount ?? null,
          minOffer: minOffer ?? null,
          floor: floor ?? null,
          currency: currency ?? null,
        },
      ]);
      const saved = getListPrices()[key];
      return localWrite({
        domain: key,
        askingPrice: saved
          ? {
              amount: saved.amount,
              minOffer: saved.minOffer ?? null,
              floor: saved.floor ?? null,
              currency: saved.currency,
            }
          : null,
      });
    },
  );

  server.registerTool(
    'portfolio_asking_prices_import',
    {
      title: 'Import asking prices from market listings',
      description:
        'Copy what a marketplace lists names for — its BIN price, minimum offer and floor — into your DomBot asking prices (the app’s "Price from listings"), so you can price in DomBot from then on and push them out with market_listings_set. `source` is one market, or `highest` for whichever listing is highest (BIN, then minimum offer, then floor, compared in USD). The winning listing sets the BIN price and currency; a minimum offer or floor it lacks is filled from the name’s other listings (the highest not above the BIN price). Amounts are rounded to whole amounts; a minimum offer or floor above the BIN price is dropped. Names that already have an asking price keep it unless `replace` is true. Only names in your portfolio (registrar, imported or in history) get a price, as in the app; a market listing for a name DomBot doesn’t otherwise know is counted in `notInPortfolio`, not imported. Reads the listings DomBot last synced (run market_sync first for fresh ones). DomBot-local — no marketplace call.',
      inputSchema: {
        domains: z
          .array(z.string())
          .min(1)
          .max(5000)
          .optional()
          .describe(
            'The names to import for, each in your portfolio. Omit for every portfolio name with a listed price.',
          ),
        source: z
          .enum(['highest', 'afternic', 'atom', 'dynadot', 'sedo', 'spaceship'])
          .default('highest')
          .describe('The market to copy from, or `highest` (default).'),
        replace: z
          .boolean()
          .default(false)
          .describe('Replace asking prices you already set (default false).'),
      },
      annotations: { readOnlyHint: false, idempotentHint: true },
    },
    async ({ domains: names, source = 'highest', replace = false }) => {
      const byName = new Map<string, MarketListing[]>();
      for (const l of marketListings()) {
        const key = toAscii(l.name);
        byName.set(key, [...(byName.get(key) ?? []), l]);
      }
      // Portfolio names only, like the app's dialog: a name known only from
      // a listing has no row to show its asking price on.
      const listedKeys = [...byName.keys()];
      const keys = names
        ? [...new Set(names.map(assertInPortfolio))]
        : listedKeys.filter(inPortfolio);
      const notInPortfolio = names ? 0 : listedKeys.length - keys.length;
      const rates = exchangeRates();
      const current = getListPrices();
      const imported: { domain: string; market: string }[] = [];
      const kept: string[] = [];
      const unlisted: string[] = [];
      const inputs: Parameters<typeof setListPrices>[0] = [];
      for (const key of keys) {
        const price = listedPriceFor(byName.get(key), source, rates);
        if (!price) {
          unlisted.push(key);
          continue;
        }
        if (current[key] && !replace) {
          kept.push(key);
          continue;
        }
        inputs.push({
          domainName: key,
          amount: price.amount,
          minOffer: price.minOffer,
          floor: price.floor,
          currency: price.currency,
        });
        imported.push({ domain: key, market: price.market });
      }
      if (inputs.length > 0) setListPrices(inputs);
      const saved = getListPrices();
      return localWrite({
        imported: imported.map(({ domain, market }) => ({
          domain,
          market,
          askingPrice: saved[domain]
            ? {
                amount: saved[domain].amount,
                minOffer: saved[domain].minOffer ?? null,
                floor: saved[domain].floor ?? null,
                currency: saved[domain].currency,
              }
            : null,
        })),
        kept,
        notListed: unlisted,
        notInPortfolio,
      });
    },
  );

  server.registerTool(
    'domain_renewal_price_set',
    {
      title: 'Set a domain’s renewal price',
      description:
        'For a single domain: set your own yearly renewal price, which overrides DomBot’s estimate (domain_renewal_price then reports source "manual"), or pass `amount: null` to go back to the estimate. Use it for a premium name or a registrar DomBot can’t quote. DomBot-local — changes nothing at the registrar.',
      inputSchema: {
        domain,
        amount: z
          .string()
          .max(40)
          .nullable()
          .describe('The yearly price, e.g. "89.99"; null clears it.'),
        currency: z
          .string()
          .max(10)
          .optional()
          .describe(
            `ISO 4217 code, e.g. "USD" (default USD). ${CURRENCY_HELP}`,
          ),
      },
      annotations: { readOnlyHint: false, idempotentHint: true },
    },
    async ({ domain, amount, currency }) => {
      const key = assertInPortfolio(domain);
      setManualPrice(
        key,
        amount === null ? null : { amount, currency: currency ?? 'USD' },
      );
      return localWrite({
        domain: key,
        renewalPrice: getManualPrices()[key] ?? null,
      });
    },
  );

  server.registerTool(
    'domain_purchase_set',
    {
      title: 'Set what you paid for a domain',
      description:
        'For a single domain: record or replace what you paid for it — the date, amount, and whether you registered it or bought it. Edits the latest purchase on record; with `resolves` (an open "added" alert) it records the purchase that answers that alert and closes it. Leaving both `date` and `amount` out deletes the purchase. Your note and any sale are kept. DomBot-local — no registrar call; recorded in the history as done by an agent. Returns the name’s `paid` and `sold`.',
      inputSchema: {
        domain,
        date: z.string().max(40).nullable().optional().describe('YYYY-MM-DD.'),
        amount: z
          .string()
          .max(40)
          .nullable()
          .optional()
          .describe('A decimal in `currency`, e.g. "1200".'),
        currency: z
          .string()
          .max(10)
          .nullable()
          .optional()
          .describe(
            `ISO 4217 code, e.g. "USD". Required with an amount. ${CURRENCY_HELP}`,
          ),
        kind: z
          .enum(['registered', 'purchased'])
          .optional()
          .describe(
            'Hand-registered, or bought (aftermarket, auction, drop). Default: what’s on record, else purchased.',
          ),
        resolves: resolvesParam,
      },
      annotations: { readOnlyHint: false, idempotentHint: true },
    },
    async ({ domain, date, amount, currency, kind, resolves }) => {
      const key = assertInPortfolio(domain);
      setPurchase(
        {
          domainName: key,
          kind,
          resolves,
          purchaseDate: date ?? null,
          amount: amount ?? null,
          currency: currency ?? null,
          // The purchase and the note save together; keep the note as is.
          notes: getPurchases()[key]?.notes ?? '',
        },
        DomainEventSource.Agent,
      );
      return localWrite({ domain: key, ...moneyOf(key) });
    },
  );

  server.registerTool(
    'domain_sale_set',
    {
      title: 'Record a domain’s sale',
      description:
        'For a single domain: record that you sold it, correct the sale on record, or undo it (`remove: true` deletes the sale). A name an account still holds stays in Owned with `salePending` until the buyer takes it, then moves to Archive as Sold with nothing to review; a name no account holds moves to Archive (Sold) at once. With no sale on record — or with `resolves` (an open "removed" alert) — it records a new sale, dated today when `date` is left out, and closes that alert; otherwise it edits the latest sale. Your note and the purchase are kept. DomBot-local — no registrar or marketplace call; recorded in the history as done by an agent. Returns the name’s `paid`, `sold`, `ownership`, `archiveLabel` and `salePending`.',
      inputSchema: {
        domain,
        date: z
          .string()
          .max(40)
          .nullable()
          .optional()
          .describe(
            'YYYY-MM-DD (default: today for a new sale, else unchanged).',
          ),
        amount: z
          .string()
          .max(40)
          .nullable()
          .optional()
          .describe(
            'A decimal in `currency`, e.g. "5000" (default: unchanged on an edit; null clears it).',
          ),
        currency: z
          .string()
          .max(10)
          .nullable()
          .optional()
          .describe(
            `ISO 4217 code, e.g. "USD". Required with an amount (default: unchanged on an edit). ${CURRENCY_HELP}`,
          ),
        fees: z
          .string()
          .max(40)
          .nullable()
          .optional()
          .describe(
            'What the sale cost (commission, escrow, broker), a decimal in `currency`; "0" for none, null for unknown (default: unchanged).',
          ),
        resolves: resolvesParam,
        remove: z
          .boolean()
          .optional()
          .describe(
            'true deletes the sale on record (the app’s Undo in the sale dialog); the other fields are ignored.',
          ),
      },
      annotations: { readOnlyHint: false, idempotentHint: true },
    },
    async ({ domain, date, amount, currency, fees, resolves, remove }) => {
      const key = assertInPortfolio(domain);
      const existing = holdings().get(key)?.sale;
      const onRecord = !!ownershipByDomain(eventsFor(key)).get(key)?.sale;
      if (remove) {
        if (!existing || !onRecord)
          throw new Error(`"${domain}" has no sale on record to remove.`);
        // Blank date and amount delete the sale; the note and purchase stay.
        setSale(
          {
            domainName: key,
            saleDate: null,
            amount: null,
            currency: null,
            notes: getPurchases()[key]?.notes ?? '',
          },
          DomainEventSource.Agent,
        );
        return localWrite({
          domain: key,
          ...moneyOf(key),
          ...ownershipOf(key),
        });
      }
      // Edit the sale on record, so a repeated call doesn't record a second
      // one. A name that sold and came back is owned again: its old sale is
      // history, and this records a new one.
      const isNew =
        !existing ||
        !onRecord ||
        (!!resolves && existing.resolves !== resolves);
      setSale(
        {
          domainName: key,
          saleDate: date ?? (isNew ? localDay() : existing.date),
          // Left out on an edit: unchanged, as the date is (so a fees-only
          // call keeps the price).
          amount:
            amount !== undefined
              ? amount
              : isNew
                ? null
                : (existing.amount ?? null),
          currency:
            currency !== undefined
              ? currency
              : isNew
                ? null
                : (existing.currency ?? null),
          ...(fees !== undefined ? { fees } : {}),
          notes: getPurchases()[key]?.notes ?? '',
          ...(isNew ? { mark: true, resolves } : {}),
        },
        DomainEventSource.Agent,
      );
      return localWrite({ domain: key, ...moneyOf(key), ...ownershipOf(key) });
    },
  );

  server.registerTool(
    'domain_sale_transferred_set',
    {
      title: 'Mark a sale handed over',
      description:
        'For a single domain: mark its latest sale complete — the buyer has the name — though one of your accounts still shows it (a buyer often takes a name at the same registrar, or sync hasn’t run), so the Sales tab stops showing it as awaiting transfer; `transferred: false` undoes that. DomBot-local — no registrar or marketplace call. Returns { domain, transferred }.',
      inputSchema: {
        domain,
        transferred: z
          .boolean()
          .describe('true: handed over (Mark complete); false: undo.'),
      },
      annotations: { readOnlyHint: false, idempotentHint: true },
    },
    async ({ domain, transferred }) => {
      const key = assertInPortfolio(domain);
      const sale = eventsFor(key)
        .filter((e) => e.type === DomainEventType.Sold)
        .sort((a, b) => b.id.localeCompare(a.id))[0];
      if (!sale) throw new Error(`"${domain}" has no sale on record.`);
      setSaleTransferred(sale.id, transferred);
      return localWrite({ domain: key, transferred });
    },
  );

  server.registerTool(
    'domain_history',
    {
      title: 'Get a domain’s history',
      description:
        'For a single domain: everything DomBot recorded about it, oldest first — arrivals and departures seen by sync, moves between your accounts, renewals, purchases, sales, and settings changes (`changed`: its `setting` — autoRenew, privacy, lock, nameservers, urlForwarding, emailForwarding, dns, or contacts — with `after`, and `before` when DomBot knew it) — plus its note and its current Owned/Archive state. Each event says who recorded it (`source`: sync, user, import, lookup, agent, or bulk: a bulk job in the app). Sync alerts ("added" and "removed") carry `alert` (open, dismissed, dropped: a departure you marked dropped, or resolved) and `resolvedBy`, the id of the event that answered it. Works for names in Archive and names no account reports. Local — no registrar call.',
      inputSchema: { domain },
      annotations: { readOnlyHint: true },
    },
    async ({ domain }) => {
      const key = assertInPortfolio(domain);
      // Answers can only come from the same name's events.
      const events = eventsFor(key);
      const answeredBy = new Map<string, string>();
      for (const e of events) if (e.resolves) answeredBy.set(e.resolves, e.id);
      const order = (e: DomainEvent) =>
        `${e.date ?? localDay(e.createdAt)}|${e.id}`;
      return json({
        domain: key,
        ...ownershipOf(key),
        notes: nameNote(key)?.text || null,
        events: [...events]
          .sort((a, b) => order(a).localeCompare(order(b)))
          .map((e) => {
            const isAlert =
              e.type === DomainEventType.Added ||
              e.type === DomainEventType.Removed;
            const resolvedBy = answeredBy.get(e.id) ?? null;
            return {
              ...e,
              alert: !isAlert
                ? null
                : resolvedBy
                  ? 'resolved'
                  : e.dropped
                    ? 'dropped'
                    : e.dismissed
                      ? 'dismissed'
                      : 'open',
              resolvedBy,
            };
          }),
      });
    },
  );

  server.registerTool(
    'domain_contacts_get',
    {
      title: 'Get domain contacts',
      description:
        'For a single domain: read its registrant, admin, tech, and billing contacts.',
      inputSchema: { accountId, registrar: optionalRegistrar, domain },
      annotations: { readOnlyHint: true },
    },
    async ({ accountId, registrar, domain }) => {
      const r = resolveRegistrar(domain, registrar, accountId);
      const account = resolveDomainAccount(r, domain, accountId);
      return json(await getRegistrarClient(r, account.id).getContacts(domain));
    },
  );

  server.registerTool(
    'domain_renew',
    {
      title: 'Renew a domain',
      description:
        'For a single domain: renew it (extend its registration). This costs money.',
      inputSchema: {
        accountId,
        registrar: optionalRegistrar,
        domain,
        years: z
          .number()
          .int()
          .positive()
          .optional()
          .describe('Number of years to renew (defaults to 1).'),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
      },
    },
    async ({ accountId, registrar, domain, years }) => {
      const r = resolveRegistrar(domain, registrar, accountId);
      const account = resolveDomainAccount(r, domain, accountId);
      return domainOp(
        r,
        domain,
        { kind: 'renew', years: years ?? 1 },
        account.id,
      );
    },
  );

  server.registerTool(
    'domain_nameservers_get',
    {
      title: 'Get nameservers',
      description:
        'For a single domain: its nameservers. Served from the local detail cache when fresh; otherwise fetched live (registrar, then the public registry) and written through. Pass `refresh` to force a live fetch.',
      inputSchema: {
        accountId,
        registrar: optionalRegistrar,
        domain,
        refresh: refreshParam,
      },
      annotations: { readOnlyHint: true },
    },
    async ({ accountId, registrar, domain, refresh }) => {
      const r = resolveRegistrar(domain, registrar, accountId);
      const account = resolveDomainAccount(r, domain, accountId);
      const detail = await getDomainDetail(
        r,
        domain,
        refresh ?? false,
        account.id,
      );
      return json(
        detail?.nameservers ??
          (await getRegistrarClient(r, account.id).getNameservers(domain)),
      );
    },
  );

  server.registerTool(
    'domain_nameservers_set',
    {
      title: 'Set nameservers',
      description:
        'For a single domain: replace its nameservers with the full set given.',
      inputSchema: {
        accountId,
        registrar: optionalRegistrar,
        domain,
        nameservers: z
          .array(z.string())
          .min(1)
          .describe(
            'The full nameserver set, e.g. ["ns1.example.net", "ns2.example.net"]',
          ),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
      },
    },
    async ({ accountId, registrar, domain, nameservers }) => {
      const r = resolveRegistrar(domain, registrar, accountId);
      const account = resolveDomainAccount(r, domain, accountId);
      return domainOp(
        r,
        domain,
        { kind: 'nameservers', nameservers },
        account.id,
      );
    },
  );

  server.registerTool(
    'domain_nameservers_reset',
    {
      title: 'Reset nameservers to the registrar’s default',
      description:
        'For a single domain: put it back on its registrar’s own default nameservers, so the registrar hosts its DNS again (Spaceship Basic DNS, Namecheap BasicDNS, Gandi LiveDNS, and so on). Use this rather than domain_nameservers_set when you don’t know the default hosts. Unsupported where the registrar’s API can’t do it (GoDaddy, NameBright, 101domain, Cloudflare, Namefi). Returns the hosts the registrar reports afterwards when it reports them.',
      inputSchema: { accountId, registrar: optionalRegistrar, domain },
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
      },
    },
    async ({ accountId, registrar, domain }) => {
      const r = resolveRegistrar(domain, registrar, accountId);
      const account = resolveDomainAccount(r, domain, accountId);
      return domainOp(
        r,
        domain,
        { kind: 'nameservers', nameservers: [], registrarDefault: true },
        account.id,
      );
    },
  );

  server.registerTool(
    'domain_dns_get',
    {
      title: 'Get DNS records',
      description: 'For a single domain: read its DNS records.',
      inputSchema: { accountId, registrar: optionalRegistrar, domain },
      annotations: { readOnlyHint: true },
    },
    async ({ accountId, registrar, domain }) => {
      const r = resolveRegistrar(domain, registrar, accountId);
      const account = resolveDomainAccount(r, domain, accountId);
      return json(
        await getRegistrarClient(r, account.id).getDnsRecords(domain),
      );
    },
  );

  server.registerTool(
    'domain_dns_set',
    {
      title: 'Set DNS records',
      description:
        'For a single domain: replace its DNS records with the full set given. This is a full replace — any record you omit is removed, and an empty array clears the zone.',
      inputSchema: {
        accountId,
        registrar: optionalRegistrar,
        domain,
        records: z
          .array(dnsRecord)
          .describe('The complete DNS record set to write.'),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
      },
    },
    // DNS records aren't part of the portfolio/detail cache (nothing in the
    // Domains table shows them), so there's no cached field to patch — but we
    // still emit the change event for consistency with the other writes.
    async ({ accountId, registrar, domain, records }) => {
      const r = resolveRegistrar(domain, registrar, accountId);
      const account = resolveDomainAccount(r, domain, accountId);
      return cachedWrite(
        () => getRegistrarClient(r, account.id).setDnsRecords(domain, records),
        {
          domain,
          accountId: account.id,
          change: {
            setting: DomainSetting.Dns,
            after: records.map(dnsRecordLine),
          },
        },
      );
    },
  );

  server.registerTool(
    'domain_contacts_set',
    {
      title: 'Set domain contacts',
      description:
        'For a single domain: update its contacts. Provide only the roles you want to change (registrant, admin, tech, billing).',
      inputSchema: {
        accountId,
        registrar: optionalRegistrar,
        domain,
        contacts: contactSet,
      },
      annotations: { readOnlyHint: false, idempotentHint: true },
    },
    // Contacts aren't part of the portfolio/detail cache; emit the event for
    // consistency (see domain_dns_set).
    async ({ accountId, registrar, domain, contacts }) => {
      const r = resolveRegistrar(domain, registrar, accountId);
      const account = resolveDomainAccount(r, domain, accountId);
      return cachedWrite(
        () =>
          getRegistrarClient(r, account.id).updateContacts(domain, contacts),
        // The roles only: contact details stay out of the history.
        {
          domain,
          accountId: account.id,
          change: {
            setting: DomainSetting.Contacts,
            after: CONTACT_ROLES.filter((role) => contacts[role]),
          },
        },
      );
    },
  );

  server.registerTool(
    'domain_set_privacy',
    {
      title: 'Set WHOIS privacy',
      description:
        'For a single domain: enable or disable WHOIS privacy. Disabling publishes the registrant contact in WHOIS; registrars that record that agreement (GoDaddy) also get the user’s IP address.',
      inputSchema: {
        accountId,
        registrar: optionalRegistrar,
        domain,
        enabled: z
          .boolean()
          .describe('true to enable WHOIS privacy, false to disable'),
      },
      annotations: { readOnlyHint: false, idempotentHint: true },
    },
    async ({ accountId, registrar, domain, enabled }) => {
      const r = resolveRegistrar(domain, registrar, accountId);
      const account = resolveDomainAccount(r, domain, accountId);
      return domainOp(r, domain, { kind: 'privacy', enabled }, account.id);
    },
  );

  server.registerTool(
    'domain_set_autorenew',
    {
      title: 'Set auto-renew',
      description: 'For a single domain: enable or disable auto-renew.',
      inputSchema: {
        accountId,
        registrar: optionalRegistrar,
        domain,
        enabled: z
          .boolean()
          .describe('true to enable auto-renew, false to disable'),
      },
      annotations: { readOnlyHint: false, idempotentHint: true },
    },
    async ({ accountId, registrar, domain, enabled }) => {
      const r = resolveRegistrar(domain, registrar, accountId);
      const account = resolveDomainAccount(r, domain, accountId);
      return domainOp(r, domain, { kind: 'autoRenew', enabled }, account.id);
    },
  );

  server.registerTool(
    'domain_set_lock',
    {
      title: 'Set domain lock',
      description:
        'For a single domain: lock or unlock it (registrar transfer lock).',
      inputSchema: {
        accountId,
        registrar: optionalRegistrar,
        domain,
        locked: z.boolean().describe('true to lock, false to unlock'),
      },
      annotations: { readOnlyHint: false, idempotentHint: true },
    },
    async ({ accountId, registrar, domain, locked }) => {
      const r = resolveRegistrar(domain, registrar, accountId);
      const account = resolveDomainAccount(r, domain, accountId);
      return domainOp(r, domain, { kind: 'lock', locked }, account.id);
    },
  );

  server.registerTool(
    'domain_email_forwarding_get',
    {
      title: 'Get email forwarding',
      description:
        'For a single domain: read its alias-style email forwarding rules (mail sent to an alias at the domain redirects to a destination address). Not supported by every registrar.',
      inputSchema: { accountId, registrar: optionalRegistrar, domain },
      annotations: { readOnlyHint: true },
    },
    async ({ accountId, registrar, domain }) => {
      const r = resolveRegistrar(domain, registrar, accountId);
      const account = resolveDomainAccount(r, domain, accountId);
      return json(
        await getRegistrarClient(r, account.id).getEmailForwarding(domain),
      );
    },
  );

  server.registerTool(
    'domain_email_forwarding_set',
    {
      title: 'Set email forwarding',
      description:
        'For a single domain: replace its email forwarding rules with the full set given. This is a full replace — any alias you omit is removed, and an empty array clears all email forwarding. Not supported by every registrar.',
      inputSchema: {
        accountId,
        registrar: optionalRegistrar,
        domain,
        forwards: z
          .array(emailForward)
          .describe('The complete set of email forwarding rules to write.'),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
      },
    },
    async ({ accountId, registrar, domain, forwards }) => {
      const r = resolveRegistrar(domain, registrar, accountId);
      const account = resolveDomainAccount(r, domain, accountId);
      return domainOp(
        r,
        domain,
        { kind: 'emailForwarding', forwards },
        account.id,
      );
    },
  );

  server.registerTool(
    'domain_url_forwarding_get',
    {
      title: 'Get URL forwarding',
      description:
        'For a single domain: read its URL forwarding rules (HTTP redirects from a host at the domain to a destination URL). A rule may report a read-only "masked" type; the set tool cannot create one. Where the registrar exposes it (Gandi), a rule also reports `https`, its source-host HTTPS mode. Not supported by every registrar.',
      inputSchema: { accountId, registrar: optionalRegistrar, domain },
      annotations: { readOnlyHint: true },
    },
    async ({ accountId, registrar, domain }) => {
      const r = resolveRegistrar(domain, registrar, accountId);
      const account = resolveDomainAccount(r, domain, accountId);
      if (!getRegistrarFeatures(r, account.id).includes('getDomainForwarding'))
        throw new Error(
          missingFeatureReason(r, 'getDomainForwarding', 'URL forwarding'),
        );
      return json(
        await getRegistrarClient(r, account.id).getDomainForwarding(domain),
      );
    },
  );

  server.registerTool(
    'domain_url_forwarding_set',
    {
      title: 'Set URL forwarding',
      description:
        'For a single domain: replace its URL forwarding rules with the full set given. This is a full replace — any rule you omit is removed, and an empty array clears all URL forwarding. Only "temporary"/"permanent" redirects can be set. Not supported by every registrar.',
      inputSchema: {
        accountId,
        registrar: optionalRegistrar,
        domain,
        forwards: z
          .array(domainForward)
          .describe('The complete set of URL forwarding rules to write.'),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
      },
    },
    async ({ accountId, registrar, domain, forwards }) => {
      const r = resolveRegistrar(domain, registrar, accountId);
      const account = resolveDomainAccount(r, domain, accountId);
      return domainOp(
        r,
        domain,
        { kind: 'urlForwarding', forwards },
        account.id,
      );
    },
  );

  server.registerTool(
    'domain_auth_code_get',
    {
      title: 'Get auth code',
      description:
        'For a single domain: read its authorization code (also called the EPP code or transfer secret) — the token the gaining registrar needs to transfer the domain away. Treat it as a secret. Not supported by every registrar.',
      inputSchema: { accountId, registrar: optionalRegistrar, domain },
      annotations: { readOnlyHint: true },
    },
    async ({ accountId, registrar, domain }) => {
      const r = resolveRegistrar(domain, registrar, accountId);
      const account = resolveDomainAccount(r, domain, accountId);
      const result = await applyDomainOp(
        { registrar: r, domainName: domain, accountId: account.id },
        { kind: 'authCode' },
      );
      // A read: surface a non-ok outcome as the tool's error, as before.
      if (result.status !== 'ok') throw new Error(result.message);
      return json({ domain, authCode: result.data?.authCode });
    },
  );

  server.registerTool(
    'domain_transfer_out_get',
    {
      title: 'Get transfer out',
      description:
        "For a single domain: read its latest outbound transfer — the request another registrar made with the auth code, as when a sale's buyer takes the name. `status` is pending (waiting on you: approve it with domain_transfer_out_approve, or the registrar lets it go on its own around `expiresAt`), approved, rejected, completed, cancelled, or unknown; `rawStatus` is the registrar's own label. `transferOut` is null when there is none. Read live. Not supported by every registrar.",
      inputSchema: { accountId, registrar: optionalRegistrar, domain },
      annotations: { readOnlyHint: true },
    },
    async ({ accountId, registrar, domain }) => {
      const r = resolveRegistrar(domain, registrar, accountId);
      const account = resolveDomainAccount(r, domain, accountId);
      return json({
        domain,
        transferOut: await getTransferOut({
          registrar: r,
          domainName: domain,
          accountId: account.id,
        }),
      });
    },
  );

  server.registerTool(
    'domain_transfer_out_approve',
    {
      title: 'Approve transfer out',
      description:
        "For a single domain: approve its pending outbound transfer (see domain_transfer_out_get), releasing it to the gaining registrar now instead of after the registrar's waiting period. The domain leaves your account. Not supported by every registrar.",
      inputSchema: { accountId, registrar: optionalRegistrar, domain },
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
      },
    },
    async ({ accountId, registrar, domain }) => {
      const r = resolveRegistrar(domain, registrar, accountId);
      const account = resolveDomainAccount(r, domain, accountId);
      return domainOp(r, domain, { kind: 'approveTransfer' }, account.id);
    },
  );

  server.registerTool(
    'domain_dnssec_get',
    {
      title: 'Get DNSSEC status',
      description:
        'For a single domain: read whether DNSSEC is enabled and, if so, its DS records (keyTag, algorithm, digestType, digest). Not supported by every registrar.',
      inputSchema: { accountId, registrar: optionalRegistrar, domain },
      annotations: { readOnlyHint: true },
    },
    async ({ accountId, registrar, domain }) => {
      const r = resolveRegistrar(domain, registrar, accountId);
      const account = resolveDomainAccount(r, domain, accountId);
      // The RegistrarClient wrapper doesn't re-expose this extended method;
      // reach through to the underlying provider.
      return json(
        await getRegistrarClient(r, account.id).provider.getDnssec(domain),
      );
    },
  );

  server.registerTool(
    'domain_renewal_price',
    {
      title: 'Estimate renewal price',
      description:
        'For a single domain: DomBot’s estimated annual renewal price, with provenance — a manual override, else a per-name registrar quote where supported, else the account’s own TLD rate captured on Sync, else the base per-TLD database. Distinct from registrar_pricing, which is the registrar’s own live quote.',
      inputSchema: { accountId, registrar: optionalRegistrar, domain },
      annotations: { readOnlyHint: true },
    },
    async ({ accountId, registrar, domain }) => {
      const r = resolveRegistrar(domain, registrar, accountId);
      const account = resolveDomainAccount(r, domain, accountId);
      const price = await getRenewalPriceLive(r, domain, account.id);
      return json(
        r === 'godaddy' && price.source === 'api'
          ? { ...price, note: GODADDY_QUOTE_NOTE }
          : price,
      );
    },
  );

  // ── Markets (docs/markets.md) ──────────────────────────────────────────────
  registerMarketTools(server);
}
