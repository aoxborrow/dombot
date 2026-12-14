import { useEffect, useState } from 'react';
import { History } from 'lucide-react';
import type { Domain } from '../../../shared/ipc';
import type { ListingTrafficHistory } from '../../../shared/markets';
import { toAscii } from '../../../shared/domain-name';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { SegmentedControl } from '@/components/ui/segmented-control';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';

type Range = '30' | '90' | '365';

const dateLabel = new Intl.DateTimeFormat(undefined, {
  year: 'numeric',
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC',
});

export function ListingTrafficHistoryDialog({
  rows,
}: {
  rows: readonly Domain[];
}) {
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button
          size="sm"
          variant="link"
          className="h-auto px-1 py-0"
          disabled={!rows.length}
        >
          <History aria-hidden />
          Daily history
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Daily listing traffic</DialogTitle>
          <DialogDescription>
            Marketplace counts for the domains in your current Listings view.
            Only dates with recorded activity are shown. Some marketplaces
            report changes on the day they sync.
          </DialogDescription>
        </DialogHeader>
        <TrafficHistory rows={rows} />
      </DialogContent>
    </Dialog>
  );
}

function TrafficHistory({ rows }: { rows: readonly Domain[] }) {
  const [range, setRange] = useState<Range>('30');
  const [attempt, setAttempt] = useState(0);
  const [history, setHistory] = useState<ListingTrafficHistory>();
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (rows.length === 0) return;
    let active = true;
    setHistory(undefined);
    setFailed(false);
    const names = [...new Set(rows.map((row) => toAscii(row.domainName)))];
    async function readHistory(): Promise<ListingTrafficHistory> {
      // Bound each RPC request even when the view includes an entire portfolio.
      const days = new Map<string, ListingTrafficHistory['days'][number]>();
      let through = '';
      for (let i = 0; i < names.length && active; i += 1000) {
        const page = await window.api.getListingTrafficHistory(
          names.slice(i, i + 1000),
        );
        if (page.through > through) through = page.through;
        for (const day of page.days) {
          const combined = days.get(day.date);
          if (combined) {
            combined.views += day.views;
            combined.leads += day.leads;
          } else days.set(day.date, { ...day });
        }
      }
      return {
        through,
        days: [...days.values()].sort((a, b) => b.date.localeCompare(a.date)),
      };
    }
    void readHistory()
      .then((result) => {
        if (active) setHistory(result);
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
    };
  }, [rows, attempt]);

  if (rows.length === 0)
    return (
      <p className="text-sm text-muted-foreground">No matching domains.</p>
    );
  if (failed)
    return (
      <div className="flex items-center gap-3">
        <p role="alert" className="text-sm text-muted-foreground">
          Couldn’t load listing traffic.
        </p>
        <Button
          variant="outline"
          size="sm"
          onClick={() => setAttempt(attempt + 1)}
        >
          Retry
        </Button>
      </div>
    );
  if (!history)
    return (
      <p role="status" className="text-sm text-muted-foreground">
        Loading traffic…
      </p>
    );

  const start = new Date(history.through);
  start.setUTCDate(start.getUTCDate() - Number(range) + 1);
  const since = start.toISOString().slice(0, 10);
  const days = history.days.filter(({ date }) => date >= since);

  return (
    <>
      <SegmentedControl<Range>
        aria-label="Traffic date range"
        size="sm"
        tone="grey"
        className="justify-self-start"
        value={range}
        onChange={setRange}
        options={[
          { value: '30', label: '30 days' },
          { value: '90', label: '90 days' },
          { value: '365', label: '1 year' },
        ]}
      />
      {days.length ? (
        <div
          role="region"
          aria-label="Traffic by date"
          tabIndex={0}
          className="max-h-[50dvh] overflow-auto rounded-md border bg-card"
        >
          <Table scrollable={false}>
            <TableHeader className="sticky top-0 bg-card">
              <TableRow>
                <TableHead scope="col">Date</TableHead>
                <TableHead scope="col" className="text-right">
                  Views
                </TableHead>
                <TableHead scope="col" className="text-right">
                  Leads
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {days.map(({ date, views, leads }) => (
                <TableRow key={date}>
                  <TableCell>
                    <time dateTime={date}>
                      {dateLabel.format(new Date(date))}
                    </time>
                  </TableCell>
                  <TableCell className="text-right font-medium tabular-nums">
                    {views.toLocaleString()}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {leads.toLocaleString()}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      ) : (
        <p role="status" className="text-sm text-muted-foreground">
          No recorded traffic in this date range.
        </p>
      )}
    </>
  );
}
