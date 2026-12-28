import type { ImportPlan, ImportRow } from '../../shared/ipc';
import { assertDomainName } from '../../shared/domain-name';

// A transport success alone cannot advance an import checkpoint. Never replay
// an ambiguous write here: it may already have committed at the server.
export function confirmedImport(
  value: unknown,
  rows: ImportRow[],
  importId: string,
) {
  const result = value as (ImportPlan & { importId: string }) | null;
  const counts: ImportPlan['counts'] = {
    new: 0,
    update: 0,
    history: 0,
    unchanged: 0,
  };
  if (
    result?.importId === importId &&
    Array.isArray(result.newFolders) &&
    Array.isArray(result.outcomes) &&
    result.outcomes.length === rows.length &&
    result.outcomes.every((outcome, i) => {
      if (
        !outcome ||
        outcome.line !== rows[i].line ||
        outcome.domain !== assertDomainName(rows[i].domain) ||
        !Object.hasOwn(counts, outcome.result) ||
        !Array.isArray(outcome.changes) ||
        !Array.isArray(outcome.warnings)
      )
        return false;
      counts[outcome.result]++;
      return true;
    }) &&
    Object.entries(counts).every(
      ([key, n]) => result.counts?.[key as keyof typeof counts] === n,
    )
  )
    return result;
  throw Error('Import unconfirmed. Check your portfolio before retrying.');
}
