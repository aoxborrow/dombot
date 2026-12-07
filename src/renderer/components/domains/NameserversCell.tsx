import { domainKey } from '../../../shared/account-key';
import { useState } from 'react';
import { ChevronDown, Loader2 } from 'lucide-react';
import type { Domain, DomainOp } from '../../../shared/ipc';
import { useAppStore } from '../../store/app';
import {
  reportOpResult,
  targetOf,
  useOpUnsupportedReason,
} from '../../lib/domain-ops';
import { useNameserverPresets } from './useNameserverPresets';
import {
  REGISTRAR_DEFAULT_OP,
  type NameserversOp,
} from '../../lib/nameserver-input';
import { cn } from '@/lib/utils';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { NameserversEditor } from './NameserversEditor';
import { DomainName } from './DomainName';

/** Registrar caveats shown inside the editor. */
const EDITOR_NOTE: Record<string, string> = {
  namebright:
    'NameBright nameserver updates are built from its documented API but haven’t been verified against a live account.',
};

/**
 * The Nameservers cell: the current set (first host + "+N"), clickable to
 * open the editor in a popover. Saving writes the full set to the registrar —
 * pessimistically, with a spinner in the cell until the registrar answers —
 * and remembers the set as a recent preset. Disabled with a tooltip where the
 * registrar can't change nameservers (Cloudflare).
 */
export function NameserversCell({ domain }: { domain: Domain }) {
  const write = useSaveNameservers(domain);
  const key = domainKey(domain);
  const pending = useAppStore((s) => s.mutating[key] ?? false);
  const [open, setOpen] = useState(false);

  const probe: DomainOp = { kind: 'nameservers', nameservers: [] };
  const reason = useOpUnsupportedReason(domain, probe);

  const save = (op: NameserversOp) => {
    setOpen(false);
    write(op);
  };

  const empty = domain.nameservers.length === 0;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          disabled={pending || reason !== null}
          title={
            reason ??
            `${domain.nameservers.join('\n')}${empty ? '' : '\n\n'}Click to edit`
          }
          className={cn(
            // -my-1 cancels the button's own py-1 so it never sets the row
            // height; -ml-1.5 (compact) likewise pulls the content back over
            // px-1.5 so it lines up with the column header, which has no button.
            'group -my-1 inline-flex max-w-[280px] cursor-pointer items-center gap-1.5 rounded-md px-1.5 py-1 text-left transition-colors disabled:cursor-default compact:-ml-1.5',
          )}
          data-cell-action
        >
          {pending ? (
            <Loader2 className="size-4 animate-spin text-muted-foreground" />
          ) : empty ? (
            <span className="text-muted-foreground/50">—</span>
          ) : (
            <span className="inline-flex min-w-0 items-baseline gap-1.5 font-mono text-[13px] text-foreground/70 compact:text-[11px]">
              <span className="truncate">{domain.nameservers[0]}</span>
              {domain.nameservers.length > 1 && (
                <span className="opacity-60">
                  +{domain.nameservers.length - 1}
                </span>
              )}
            </span>
          )}
          {!pending && reason === null && (
            <ChevronDown
              className="size-3.5 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100"
              aria-hidden
            />
          )}
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-96">
        {open && (
          <EditorWithPresets
            domain={domain}
            onSave={save}
            onCancel={() => setOpen(false)}
          />
        )}
      </PopoverContent>
    </Popover>
  );
}

/**
 * The cell's editor in a dialog, for the row menu's Nameservers…: the column
 * can be hidden, and Listings doesn't have it.
 */
export function NameserversDialog({
  domain,
  onClose,
}: {
  domain: Domain;
  onClose: () => void;
}) {
  const write = useSaveNameservers(domain);
  const presets = useNameserverPresets();
  const registrarDefault = useRegistrarDefault(domain);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Nameservers</DialogTitle>
          <DialogDescription>
            For{' '}
            <span className="font-mono text-foreground">
              <DomainName name={domain.domainName} />
            </span>
            . One per line. Replaces the full set at the registrar.
          </DialogDescription>
        </DialogHeader>
        <NameserversEditor
          initial={domain.nameservers}
          presets={presets}
          registrarDefault={registrarDefault}
          note={EDITOR_NOTE[domain.registrar]}
          onSave={(op) => {
            onClose();
            write(op);
          }}
          onCancel={onClose}
        />
      </DialogContent>
    </Dialog>
  );
}

/**
 * Writes a full nameserver set at the registrar, pessimistically (the row
 * shows pending until it answers), and remembers it as a recent preset. A
 * reset to the registrar's default isn't a set to remember.
 */
function useSaveNameservers(domain: Domain) {
  const applyDomainOp = useAppStore((s) => s.applyDomainOp);
  const rememberNameservers = useAppStore((s) => s.rememberNameservers);
  return (op: NameserversOp) => {
    void applyDomainOp(targetOf(domain), op).then((result) => {
      if (reportOpResult(op, result) && !op.registrarDefault)
        void rememberNameservers(op.nameservers);
    });
  };
}

/** The editor's "Registrar default DNS" choice for a row: offered on every
 *  registrar, disabled with the reason where its API can't do it. */
function useRegistrarDefault(domain: Domain) {
  const registrars = useAppStore((s) => s.registrars);
  const reason = useOpUnsupportedReason(domain, REGISTRAR_DEFAULT_OP);
  const name =
    registrars?.find((r) => r.name === domain.registrar)?.displayName ??
    'the registrar';
  return {
    description: `Back on ${name}’s own nameservers, so ${name} hosts the DNS.`,
    reason,
  };
}

// Mounted only while the popover is open, so the preset derivation (a pass
// over the whole portfolio) runs once per open rather than once per row.
function EditorWithPresets({
  domain,
  onSave,
  onCancel,
}: {
  domain: Domain;
  onSave: (op: NameserversOp) => void;
  onCancel: () => void;
}) {
  const presets = useNameserverPresets();
  const registrarDefault = useRegistrarDefault(domain);

  return (
    <div className="flex flex-col gap-2">
      <p className="text-sm font-medium">
        Nameservers for{' '}
        <span className="font-mono font-normal">
          <DomainName name={domain.domainName} />
        </span>
      </p>
      <p className="text-xs text-muted-foreground">
        One per line. Replaces the full set at the registrar.
      </p>
      <NameserversEditor
        initial={domain.nameservers}
        presets={presets}
        registrarDefault={registrarDefault}
        note={EDITOR_NOTE[domain.registrar]}
        onSave={onSave}
        onCancel={onCancel}
      />
    </div>
  );
}
