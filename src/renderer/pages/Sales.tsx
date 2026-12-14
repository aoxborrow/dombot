import { selectDisplayedDetail } from '../store/portfolio-optimism';
import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  ArrowUpRight,
  Building2,
  CalendarCheck,
  Clock,
  Coins,
  FileSpreadsheet,
  CircleCheck,
  Ellipsis,
  Globe,
  History,
  Pencil,
  Receipt,
  Store,
  Undo2,
} from 'lucide-react';
import { domainKey } from '../../shared/account-key';
import { toAscii, toUnicode } from '../../shared/domain-name';
import type { Domain } from '../../shared/ipc';
import { localDay } from '../../shared/domain-events';
import {
  DEFAULT_CURRENCY,
  DEFAULT_NUMBER_FORMAT,
  formatMoney,
} from '../../shared/money';
import { compactMoney } from '../lib/renewals';
import { conversionText } from '../../shared/exchange-rates';
import {
  filterSaleRecords,
  recordIn,
  saleRecordsCsv,
  saleTld,
  type SaleRecord,
  type SaleSource,
} from '../../shared/sales';
import { useAppStore } from '../store/app';
import { accountName } from '../lib/domain-history';
import {
  PAST_DATE_PRESETS,
  NO_DATE_RANGE,
  matchesDateRange,
  resolveDateRange,
  type DateRange,
} from '../lib/date-range';
import {
  isPending,
  isUnderWay,
  saleSourceLabel,
  saleStatusLabel,
  useSaleRecords,
} from '../lib/sales';
import { MarketLogo } from '../components/RegistrarLogo';
import { DataTable, type DataColumn } from '../components/data-table/DataTable';
import { useColumnLayout } from '../components/data-table/ColumnPicker';
import { applyColumnLayout } from '../components/data-table/column-layout';
import {
  FilterToolbar,
  listField,
  ToolbarSwitch,
} from '../components/data-table/FilterToolbar';
import type { FilterField } from '../components/data-table/FilterBar';
import { dateRangeField } from '../components/data-table/DateRangeFilter';
import { SaleDialog } from '../components/domains/SaleDialog';
import { SaleApproveTransfer } from '../components/sales/SaleApproveTransfer';
import {
  SaleAuthCode,
  pastedAuthCodeFrom,
} from '../components/sales/SaleAuthCode';
import { SaleStepButton } from '../components/sales/SaleStepButton';
import { SaleUnlock, waitsForUnlock } from '../components/sales/SaleUnlock';
import { SalesCards, heldFor } from '../components/sales/SalesCards';
import { EmptyState } from '../components/EmptyState';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/utils';
import { DomainName } from '../components/domains/DomainName';

// The Sales tab (docs/sales-tab.md): every sale, from every source, one row
// each; sales under way pin to the top with their next step. The cards above
// add up what the filters leave, so a market, TLD, registrar or date filter
// shows that slice's totals, in your preferred currency (or the one the
// Currency filter picks): a sale in another is converted at its month's
// average (docs/exchange-rates.md). Rows keep their own amounts, with the
// conversion on hover, and sort by their converted value.

type SortKey =
  | 'name'
  | 'soldOn'
  | 'source'
  | 'price'
  | 'fees'
  | 'net'
  | 'status'
  | 'paidOutOn'
  | 'held'
  | 'profit';

export default function Sales() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  // All, or only the sales that haven't finished (like Activity's Needs
  // review): under way at a market, or waiting on the buyer to take the name.
  const pendingOnly = params.get('pending') === '1';
  const setView = (pending: boolean) => {
    const next = new URLSearchParams(params);
    if (pending) next.set('pending', '1');
    else next.delete('pending');
    setParams(next, { replace: true });
    setPage(0);
  };
  const records = useSaleRecords();
  const catalog = useAppStore((s) => s.marketCatalog);
  const registrars = useAppStore((s) => s.registrars);
  const marketAccounts = useAppStore((s) => s.marketAccounts);
  const settings = useAppStore((s) => s.settings);
  const setSaleTransferred = useAppStore((s) => s.setSaleTransferred);
  const numberFormat = settings?.numberFormat ?? DEFAULT_NUMBER_FORMAT;
  const preferred = settings?.preferredCurrency ?? DEFAULT_CURRENCY;
  const fx = useAppStore((s) => s.exchangeRates);
  // formatMoney takes no sign, so a loss is formatted unsigned and given a
  // minus sign here. Fees, net, cost and profit keep their cents; a sale's
  // price is whole, like the listing price it usually was, and so are the
  // cards' totals.
  const money = (
    amount: string | null,
    currency: string | null,
    whole = false,
  ) =>
    amount && currency
      ? `${amount.startsWith('-') ? '−' : ''}${formatMoney(
          amount.replace(/^-/, ''),
          currency,
          preferred,
          numberFormat,
          whole,
        )}`
      : null;

  const [search, setSearch] = useState('');
  const [sold, setSold] = useState<DateRange>(NO_DATE_RANGE);
  const [sources, setSources] = useState<string[]>([]);
  const [currencies, setCurrencies] = useState<string[]>([]);
  const [tlds, setTlds] = useState<string[]>([]);
  const [registrarIds, setRegistrarIds] = useState<string[]>([]);
  const [sortKey, setSortKey] = useState<SortKey>('soldOn');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState(50);
  const [editing, setEditing] = useState<SaleRecord | null>(null);
  const [exportNote, setExportNote] = useState<string | null>(null);

  const sourceName = (source: SaleSource) => saleSourceLabel(source, catalog);
  const registrarName = (r: SaleRecord) =>
    accountName(registrars, r.registrarAccountId) ?? '';
  // Sales waiting on you can only be acted on through an account that's
  // still connected, turned on and set up.
  const liveMarketAccounts = useMemo(
    () =>
      new Set(
        (marketAccounts ?? [])
          .filter((a) => a.enabled && a.configured)
          .map((a) => a.id),
      ),
    [marketAccounts],
  );

  // Filter: search and chips. The date bounds go through filterSaleRecords
  // so an undated sale is left out of a bounded range and counted.
  const { rows, undated } = useMemo(() => {
    const range = resolveDateRange(sold);
    const byDate = filterSaleRecords(records, {
      from: range.from,
      to: range.to,
      sources: sources as SaleSource[],
      currency: '',
    });
    const q = search.trim().toLowerCase();
    return {
      rows: byDate.records.filter(
        (r) =>
          (!currencies.length || currencies.includes(r.currency ?? '')) &&
          (!tlds.length || tlds.includes(saleTld(r))) &&
          (!registrarIds.length ||
            registrarIds.includes(r.registrarAccountId ?? '')) &&
          (!q ||
            r.name.includes(q) ||
            toUnicode(r.name).toLowerCase().includes(q)),
      ),
      undated: byDate.undated,
    };
  }, [records, sold, sources, currencies, tlds, registrarIds, search]);

  // The names pending sales have yet to hand over, as your registrar accounts
  // hold them now, for each row's Unlock and Approve transfer. Where a
  // registrar's list doesn't say whether a name is locked, its detail is
  // fetched (as the Domains table does), and an unlock lands there too;
  // until then the row has no Unlock, rather than an Unlocked that may not
  // be so. A name in more than one account gets neither: like Send auth
  // code, DomBot won't guess which.
  const portfolio = useAppStore((s) => s.portfolio);
  const enriched = useAppStore(selectDisplayedDetail);
  const enrichVisible = useAppStore((s) => s.enrichVisible);
  const heldDomains = useMemo(() => {
    const pending = new Set(records.filter(isPending).map((r) => r.name));
    const held = new Map<string, Domain | null>();
    for (const d of portfolio) {
      const name = toAscii(d.domainName);
      if (d.departed || d.source === 'imported' || !pending.has(name)) continue;
      held.set(name, held.has(name) ? null : d);
    }
    return held;
  }, [records, portfolio]);
  useEffect(() => {
    void enrichVisible(
      [...heldDomains.values()].filter((d): d is Domain => d !== null),
    );
  }, [heldDomains, enrichVisible]);
  const heldDomain = (r: SaleRecord): Domain | undefined => {
    const d = isPending(r) ? heldDomains.get(r.name) : undefined;
    if (!d) return undefined;
    // A list with nameservers reports the lock too (enrichVisible's rule).
    const detail = enriched[domainKey(d)];
    return detail ?? (d.nameservers.length > 0 ? d : undefined);
  };

  const pendingCount = useMemo(() => rows.filter(isPending).length, [rows]);
  const viewRows = useMemo(
    () => (pendingOnly ? rows.filter(isPending) : rows),
    [rows, pendingOnly],
  );
  // The totals' currency: one the Currency filter picks alone, else yours.
  const totalsCurrency = currencies.length === 1 ? currencies[0] : preferred;
  // Each row in your currency, for sorting amounts across currencies; one
  // DomBot can't convert sorts by its own figures.
  const inPreferred = useMemo(
    () =>
      new Map(
        viewRows.map((r) => [r, recordIn(r, preferred, fx)?.record ?? r]),
      ),
    [viewRows, preferred, fx],
  );

  // Pending first, then the chosen sort; blanks last either way.
  const sorted = useMemo(() => {
    const value = (row: SaleRecord): string | number | null => {
      const r = inPreferred.get(row) ?? row;
      switch (sortKey) {
        case 'name':
          return r.name;
        case 'soldOn':
          return r.soldOn;
        case 'source':
          return sourceName(r.source).toLowerCase();
        case 'price':
          return r.price === null ? null : Number(r.price);
        case 'fees':
          return r.fees === null ? null : Number(r.fees);
        case 'net':
          return r.net === null ? null : Number(r.net);
        case 'status':
          return saleStatusLabel(r);
        case 'paidOutOn':
          return r.paidOutOn;
        case 'held':
          return r.holdingDays;
        case 'profit':
          return r.profit === null ? null : Number(r.profit);
      }
    };
    const dir = sortDir === 'asc' ? 1 : -1;
    return [...viewRows].sort((a, b) => {
      const pin = Number(isPending(b)) - Number(isPending(a));
      if (pin) return pin;
      const va = value(a);
      const vb = value(b);
      if (va === null || vb === null)
        return va === vb ? 0 : va === null ? 1 : -1;
      return (va < vb ? -1 : va > vb ? 1 : 0) * dir;
    });
    // sourceName reads the catalog.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewRows, inPreferred, sortKey, sortDir, catalog]);

  const toggleSort = (key: string) => {
    if (key === sortKey) setSortDir(sortDir === 'asc' ? 'desc' : 'asc');
    else {
      setSortKey(key as SortKey);
      setSortDir(key === 'name' || key === 'source' ? 'asc' : 'desc');
    }
    setPage(0);
  };

  // Filter options, counted over every record.
  const sourceOptions = useMemo(() => {
    const counts = new Map<SaleSource, number>();
    for (const r of records)
      counts.set(r.source, (counts.get(r.source) ?? 0) + 1);
    return [...counts]
      .map(([value, count]) => ({ value, label: sourceName(value), count }))
      .sort((a, b) => a.label.localeCompare(b.label));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [records, catalog]);
  const tldOptions = useMemo(() => {
    const counts = new Map<string, number>();
    for (const r of records) {
      const tld = saleTld(r);
      counts.set(tld, (counts.get(tld) ?? 0) + 1);
    }
    return [...counts]
      .map(([value, count]) => ({ value, label: `.${value}`, count }))
      .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
  }, [records]);
  // By the account that held the name; '' is a sale with none on record.
  const registrarOptions = useMemo(() => {
    const counts = new Map<string, number>();
    for (const r of records) {
      const id = r.registrarAccountId ?? '';
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    return [...counts]
      .map(([value, count]) => ({
        value,
        label: (value && accountName(registrars, value)) || 'Unknown',
        count,
      }))
      .sort((a, b) => a.label.localeCompare(b.label));
  }, [records, registrars]);
  const currencyOptions = useMemo(() => {
    const counts = new Map<string, number>();
    for (const r of records)
      if (r.currency) counts.set(r.currency, (counts.get(r.currency) ?? 0) + 1);
    return [...counts]
      .map(([value, count]) => ({ value, label: value, count }))
      .sort((a, b) => b.count - a.count);
  }, [records]);

  // TLD and Registrar first in the Filters menu, as on every table, though
  // neither is a default chip.
  const filterFields: FilterField[] = [
    listField(
      {
        key: 'tld',
        label: 'TLD',
        icon: Globe,
        options: tldOptions,
        selected: tlds,
        plural: 'TLDs',
      },
      (next) => {
        setTlds(next);
        setPage(0);
      },
    ),
    listField(
      {
        key: 'registrar',
        label: 'Registrar',
        icon: Building2,
        options: registrarOptions,
        selected: registrarIds,
        plural: 'registrars',
      },
      (next) => {
        setRegistrarIds(next);
        setPage(0);
      },
    ),
    dateRangeField({
      key: 'soldOn',
      label: 'Sold',
      icon: CalendarCheck,
      range: sold,
      presets: PAST_DATE_PRESETS,
      count: (range) =>
        records.filter((r) => matchesDateRange(r.soldOn, range)).length,
      onChange: (next) => {
        setSold(next);
        setPage(0);
      },
    }),
    listField(
      {
        key: 'source',
        label: 'Where',
        icon: Store,
        options: sourceOptions,
        selected: sources,
        plural: 'sources',
      },
      (next) => {
        setSources(next);
        setPage(0);
      },
    ),
    listField(
      {
        key: 'currency',
        label: 'Currency',
        icon: Coins,
        options: currencyOptions,
        selected: currencies,
        plural: 'currencies',
      },
      (next) => {
        setCurrencies(next);
        setPage(0);
      },
    ),
  ];

  async function exportCsv() {
    const csv = saleRecordsCsv(sorted, {
      source: (r) => sourceName(r.source),
      registrar: registrarName,
    });
    try {
      const result = await window.api.saveTextFile(
        csv,
        `dombot-sales-${localDay()}.csv`,
      );
      if (!result.saved) return;
      setExportNote(
        `Exported ${sorted.length} sale${sorted.length === 1 ? '' : 's'}`,
      );
    } catch (err) {
      setExportNote(err instanceof Error ? err.message : 'Export failed');
    }
    setTimeout(() => setExportNote(null), 4000);
  }

  const dash = <span className="text-muted-foreground">—</span>;
  // In another currency than yours, the conversion shows on hover.
  const amountCell = (
    amount: string | null,
    r: SaleRecord,
    className?: string,
    whole = false,
  ) => {
    const text = money(amount, r.currency, whole);
    if (!text) return dash;
    let title: string | undefined;
    if (r.currency && r.currency !== preferred) {
      const c = fx.convert(amount!, r.currency, preferred, r.soldOn);
      title = c
        ? conversionText(
            text,
            money(String(c.amount), preferred, whole)!,
            c,
            r.soldOn,
          )
        : `DomBot can’t convert ${r.currency}`;
    }
    return (
      <span className={className} title={title}>
        {text}
      </span>
    );
  };

  const columns: DataColumn<SaleRecord>[] = [
    {
      key: 'name',
      label: 'Domain',
      // First and always shown; the Columns picker moves and hides the rest.
      locked: true,
      cell: (r) => (
        <span className="flex items-center justify-between gap-2">
          <span className="font-mono">
            <DomainName name={r.name} />
          </span>
          <RowMenu
            record={r}
            marketName={sourceName(r.source)}
            website={catalog.find((m) => m.id === r.source)?.website}
            onHistory={() =>
              navigate(`/activity?q=${encodeURIComponent(toUnicode(r.name))}`)
            }
            onEdit={() => setEditing(r)}
            onTransferred={(t) => void setSaleTransferred(r.eventId!, t)}
          />
        </span>
      ),
    },
    {
      key: 'soldOn',
      label: 'Sold',
      cell: (r) =>
        r.soldOn ? (
          <span className="whitespace-nowrap tabular-nums">{r.soldOn}</span>
        ) : (
          <span className="text-muted-foreground">Undated</span>
        ),
    },
    {
      key: 'source',
      label: 'Where',
      cell: (r) => (
        <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
          {r.source !== 'private' && r.source !== 'imported' && (
            <MarketLogo
              market={r.source === 'market' ? null : r.source}
              label={sourceName(r.source)}
              className="size-4 p-[1.5px] text-muted-foreground"
            />
          )}
          <span
            className={cn(
              (r.source === 'private' || r.source === 'imported') &&
                'text-muted-foreground',
            )}
          >
            {sourceName(r.source)}
          </span>
        </span>
      ),
    },
    {
      key: 'price',
      label: 'Price',
      align: 'right',
      cell: (r) =>
        amountCell(
          r.price,
          r,
          cn(
            'tabular-nums',
            r.status === 'cancelled' && 'text-muted-foreground line-through',
          ),
          true,
        ),
    },
    {
      key: 'fees',
      label: 'Fees',
      align: 'right',
      hideOnMobile: true,
      cell: (r) => (
        <span
          className="text-muted-foreground tabular-nums"
          title={
            r.feesEstimated
              ? 'Estimated from the market’s published commission rates'
              : undefined
          }
        >
          {r.status === 'cancelled' ? '—' : (money(r.fees, r.currency) ?? '—')}
          {r.feesEstimated && r.status !== 'cancelled' && '*'}
        </span>
      ),
    },
    {
      key: 'net',
      label: 'Net',
      align: 'right',
      cell: (r) =>
        r.status === 'cancelled'
          ? dash
          : amountCell(r.net, r, 'tabular-nums font-medium'),
    },
    {
      key: 'status',
      label: 'Status',
      cellClassName: 'py-1',
      cell: (r) => {
        // Once the name has moved (only the payout's left), the steps are
        // behind it: the status says so, without their buttons.
        const moved = r.step === 'payout';
        const held = moved ? undefined : heldDomain(r);
        // The buttons follow the status, as Activity's answers follow the
        // details.
        return (
          <span className="flex items-center gap-3">
            <span
              className={cn(
                'inline-flex items-center gap-1.5 whitespace-nowrap',
                r.status !== 'completed' && 'text-muted-foreground',
                ((isUnderWay(r) && r.step && !moved) || r.awaitingTransfer) &&
                  'font-medium text-foreground',
              )}
            >
              <span
                className={cn(
                  'size-2 rounded-full',
                  // Amber: not finished (under way at the market, or a sold
                  // name still in your account to hand over). A green ring
                  // once the name has moved: done but for the money.
                  moved
                    ? 'border-[1.5px] border-brand'
                    : isUnderWay(r)
                      ? 'bg-amber-500'
                      : r.status === 'cancelled'
                        ? 'bg-muted-foreground/40'
                        : r.awaitingTransfer
                          ? 'bg-amber-500'
                          : 'bg-brand',
                )}
                aria-hidden
              />
              {saleStatusLabel(r)}
            </span>
            {/* What you can do, in order: unlock the name, send its code,
                approve the buyer's transfer. Every step the row can take
                shows from the start; one waits, disabled, until the step
                before it is done. */}
            <span className="flex items-start gap-1.5">
              {held && <SaleUnlock domain={held} />}
              {r.step === 'auth_code' &&
                r.marketAccountId &&
                r.marketSaleId &&
                liveMarketAccounts.has(r.marketAccountId) && (
                  <SaleAuthCode
                    accountId={r.marketAccountId}
                    saleId={r.marketSaleId}
                    name={r.name}
                    pasteFrom={pastedAuthCodeFrom(
                      heldDomains.get(r.name),
                      registrars,
                    )}
                    waitingOn={
                      waitsForUnlock(held, registrars)
                        ? 'Unlock the name first: the buyer’s registrar can’t take it while it’s locked'
                        : null
                    }
                  />
                )}
              {/* The market has the code, through DomBot or not: a step
                  done, shown until the sale finishes. */}
              {r.step !== 'auth_code' &&
                !moved &&
                isUnderWay(r) &&
                r.authCodeSent && (
                  <SaleStepButton
                    disabled
                    title="The market has the transfer auth code"
                  >
                    Auth code sent
                  </SaleStepButton>
                )}
              {held && <SaleApproveTransfer domain={held} />}
              {/* Handed over without leaving the registrar (an account change
                there), or otherwise done: it stops waiting. */}
              {r.awaitingTransfer && r.eventId && (
                <SaleStepButton
                  title="The buyer has the name; stop showing this sale as waiting"
                  onClick={() => void setSaleTransferred(r.eventId!, true)}
                >
                  Mark complete
                </SaleStepButton>
              )}
            </span>
          </span>
        );
      },
    },
    {
      key: 'paidOutOn',
      label: 'Paid out',
      hideOnMobile: true,
      cell: (r) =>
        r.paidOutOn ? (
          <span className="whitespace-nowrap text-muted-foreground tabular-nums">
            {r.paidOutOn}
          </span>
        ) : (
          dash
        ),
    },
    {
      key: 'held',
      label: 'Held',
      align: 'right',
      hideOnMobile: true,
      cell: (r) =>
        r.holdingDays === null ? (
          dash
        ) : (
          <span
            className="whitespace-nowrap text-muted-foreground tabular-nums"
            title={r.acquiredOn ? `Since ${r.acquiredOn}` : undefined}
          >
            {heldFor(r.holdingDays)}
          </span>
        ),
    },
    {
      key: 'profit',
      label: 'Profit',
      align: 'right',
      hideOnMobile: true,
      cell: (r) =>
        r.profit === null ? (
          dash
        ) : (
          <span
            className={cn(
              'tabular-nums',
              Number(r.profit) < 0 && 'text-destructive',
            )}
            title={
              r.cost
                ? `Cost ${money(r.cost, r.currency)}${
                    r.costPaid
                      ? ` (paid ${money(r.costPaid.amount, r.costPaid.currency)}, converted at the purchase month’s average)`
                      : ''
                  }${r.acquiredOn ? `, ${r.acquiredOn}` : ''}`
                : undefined
            }
          >
            {money(r.profit, r.currency)}
          </span>
        ),
    },
  ];

  // The columns shown and their order, remembered on this device; the
  // Columns button in the table's footer changes them.
  const { layout: columnLayout, setLayout: setColumnLayout } = useColumnLayout(
    'sales',
    columns,
  );
  const shownColumnKeys = applyColumnLayout(columns, columnLayout)
    .map((c) => c.key)
    .join(' ');
  // A sort whose column is hidden goes back to the default, or Domain when
  // that's hidden too, so a header always shows the sort.
  useEffect(() => {
    const shown = new Set(shownColumnKeys.split(' '));
    if (shown.has(sortKey)) return;
    const useDefault = shown.has('soldOn');
    setSortKey(useDefault ? 'soldOn' : 'name');
    setSortDir(useDefault ? 'desc' : 'asc');
  }, [shownColumnKeys, sortKey]);

  if (records.length === 0) {
    return (
      <div className="mx-auto flex w-full max-w-[1400px] flex-col gap-6">
        <h1 className="text-2xl font-bold sm:text-[32px]">Sales</h1>
        <EmptyState
          boxed
          title="No sales yet"
          description="Market sales and private sales you record show up here."
        />
      </div>
    );
  }

  const exportButton = (
    <div className="ml-auto flex flex-wrap items-center gap-3">
      {exportNote && (
        <span className="text-sm text-brand" role="status">
          {exportNote}
        </span>
      )}
      <Button
        variant="outline"
        onClick={() => void exportCsv()}
        disabled={sorted.length === 0}
      >
        <FileSpreadsheet />
        Export CSV
      </Button>
    </div>
  );

  return (
    <div className="flex min-h-0 w-full flex-1 flex-col">
      <div className="-m-1 flex min-h-0 flex-col gap-[13px] overflow-y-auto p-1 short:gap-[9px]">
        <div className="mb-1 flex min-h-9 items-start justify-between gap-4 short:mb-[7px]">
          <h1 className="mt-1.5 flex min-w-0 items-baseline gap-2.5 text-2xl font-bold leading-none sm:mt-0.5 sm:text-[32px]">
            Sales
            {/* The view, as on Domains. */}
            <span className="text-sm font-semibold uppercase tracking-wider text-brand sm:text-base">
              {pendingOnly ? 'Pending' : 'All'}
            </span>
          </h1>
        </div>

        <SalesCards
          rows={viewRows}
          pendingView={pendingOnly}
          currency={totalsCurrency}
          fx={fx}
          money={money}
          compact={(n, currency) =>
            compactMoney(n, currency, preferred, numberFormat)
          }
        />

        <FilterToolbar
          id="sales"
          switch={
            <ToolbarSwitch
              fillOnPhone
              label="Which sales to show"
              options={[
                {
                  id: 'all',
                  label: 'All',
                  icon: Receipt,
                  count: rows.length,
                  active: !pendingOnly,
                  onClick: () => setView(false),
                },
                {
                  id: 'pending',
                  label: 'Pending',
                  icon: Clock,
                  count: pendingCount,
                  active: pendingOnly,
                  onClick: () => setView(true),
                },
              ]}
            />
          }
          search={search}
          onSearch={(value) => {
            setSearch(value);
            setPage(0);
          }}
          fields={filterFields}
          presets={['soldOn', 'source']}
        >
          {undated > 0 && (
            <span className="text-xs text-muted-foreground">
              {undated} undated sale{undated === 1 ? '' : 's'} left out
            </span>
          )}
          {exportButton}
        </FilterToolbar>
      </div>

      <DataTable
        className="mt-[13px]"
        rows={sorted}
        columns={columns}
        layout={columnLayout}
        onLayoutChange={setColumnLayout}
        rowKey={(r) => r.id}
        sort={{ key: sortKey, dir: sortDir }}
        onSort={toggleSort}
        page={page}
        pageSize={pageSize}
        onPageChange={setPage}
        onPageSizeChange={setPageSize}
        rowClassName={(r) =>
          (isUnderWay(r) && r.step && r.step !== 'payout') || r.awaitingTransfer
            ? 'bg-amber-500/[0.06]'
            : undefined
        }
        empty={
          pendingOnly && !pendingCount
            ? 'No sales pending.'
            : 'No sales match the current filters.'
        }
      />

      {editing && (
        <SaleDialog
          domain={{ domainName: toUnicode(editing.name) }}
          eventId={editing.eventId ?? undefined}
          onClose={() => setEditing(null)}
        />
      )}
    </div>
  );
}

function RowMenu({
  record: r,
  marketName,
  website,
  onHistory,
  onEdit,
  onTransferred,
}: {
  record: SaleRecord;
  marketName: string;
  website: string | undefined;
  onHistory: () => void;
  onEdit: () => void;
  onTransferred: (transferred: boolean) => void;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={`Actions for the sale of ${toUnicode(r.name)}`}
          className="-my-2 w-7 text-muted-foreground hover:bg-transparent hover:text-foreground dark:hover:bg-transparent"
        >
          <Ellipsis />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-52">
        <DropdownMenuItem onSelect={onHistory}>
          <History />
          History
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={onEdit}
          // A market sale with no event yet has nothing of yours to edit.
          disabled={!r.eventId}
        >
          <Pencil />
          Edit sale…
        </DropdownMenuItem>
        {r.awaitingTransfer && r.eventId && (
          <DropdownMenuItem onSelect={() => onTransferred(true)}>
            <CircleCheck />
            Mark complete
          </DropdownMenuItem>
        )}
        {/* Back to awaiting transfer, if an account still holds it. */}
        {r.transferred && (
          <DropdownMenuItem onSelect={() => onTransferred(false)}>
            <Undo2 />
            Undo Mark complete
          </DropdownMenuItem>
        )}
        {website && (
          <DropdownMenuItem
            onSelect={() => void window.api.openExternal(website)}
          >
            <ArrowUpRight />
            Open {marketName}
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
