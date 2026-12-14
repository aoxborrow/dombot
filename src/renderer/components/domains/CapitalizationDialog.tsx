import { useState } from 'react';
import { toast } from 'sonner';
import { toUnicode } from '../../../shared/domain-name';
import { spellingToKeep } from '../../../shared/domain-spelling';
import { useAppStore } from '../../store/app';
import { useSpelled } from '../../lib/spelling';
import { ActionHeader } from '../actions/ActionDialog';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

/**
 * Capitalization…: how DomBot shows a name, like DomBot.ai for dombot.ai
 * (shared/domain-spelling.ts). Only the capitals can change. Saved, it's
 * sent as the display name to Afternic and SellerHub where they list the
 * name; a registrar keeps the name as it is.
 */
export function CapitalizationDialog({
  domainName,
  onClose,
}: {
  domainName: string;
  onClose: () => void;
}) {
  const save = useAppStore((s) => s.saveDomainSpellings);
  const current = useSpelled()(domainName);
  const plain = toUnicode(domainName);
  const [value, setValue] = useState(current);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function submit(spelling: string | null) {
    setError(null);
    let next: string | null;
    try {
      next = spelling === null ? null : spellingToKeep(domainName, spelling);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Not the same name.');
      return;
    }
    setSaving(true);
    try {
      const refused = await save([{ domainName, spelling: next }]);
      onClose();
      const shown = next ?? plain;
      if (refused.length === 0) {
        toast.success(`Shown as ${shown}`);
      } else {
        toast.error(`Shown as ${shown} in DomBot`, {
          description: refused
            .map((r) => `${r.market} kept its own: ${r.message}`)
            .join('\n'),
        });
      }
    } catch (err) {
      const raw = err instanceof Error ? err.message : 'Could not save.';
      setError(raw.replace(/^Error invoking remote method '[^']+':\s*/, ''));
      setSaving(false);
    }
  }

  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="sm:max-w-md">
        <ActionHeader title="Capitalization" names={[domainName]} />
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            void submit(value);
          }}
        >
          <div className="flex flex-col gap-2">
            <Label htmlFor="domain-capitalization">Show this name as</Label>
            <Input
              id="domain-capitalization"
              className="font-mono"
              autoFocus
              autoComplete="off"
              spellCheck={false}
              maxLength={300}
              value={value}
              onChange={(e) => setValue(e.target.value)}
            />
            <p className="text-sm text-muted-foreground">
              Change only which letters are capitals. DomBot shows it this way
              everywhere and sends it to Afternic and SellerHub where they list
              the name. Your registrar keeps the name as it is.
            </p>
          </div>
          {error && (
            <p className="text-sm text-destructive" role="alert">
              {error}
            </p>
          )}
          <DialogFooter>
            {current !== plain && (
              <Button
                type="button"
                variant="ghost"
                className="sm:mr-auto"
                disabled={saving}
                onClick={() => void submit(null)}
              >
                Use {plain}
              </Button>
            )}
            <Button
              type="button"
              variant="outline"
              disabled={saving}
              onClick={onClose}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={saving}>
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
