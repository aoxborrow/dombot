import {
  assertDomainName,
  isDomainKey,
  toAscii,
} from '../../shared/domain-name';
import { cleanSpelling, spellingToKeep } from '../../shared/domain-spelling';
import type { DomainSpellingInput } from '../../shared/ipc';
import { Namespace } from '../storage/namespace';

// Your capitalization of a name (shared/domain-spelling.ts), keyed by
// `toAscii(name)` like the other things you set about a name. User data:
// never cleared by "Clear cache", always exported. Only you set it: a
// registrar or market's own capitals never write here.

export const SPELLINGS_NAMESPACE = 'domain-spellings';

interface StoredSpelling {
  spelling: string;
  updatedAt: number;
}

const store = new Namespace<StoredSpelling>(SPELLINGS_NAMESPACE);

/** Every name's spelling, keyed by `toAscii(name)`. */
export function getDomainSpellings(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(store.all())) {
    out[key] = value.spelling;
  }
  return out;
}

/** One name's spelling, or null when it's shown plain. */
export function domainSpelling(name: string): string | null {
  return store.get(toAscii(name))?.spelling ?? null;
}

/**
 * Set or clear (null, or the plain lowercase name) many names' spellings in
 * one write. Every input is checked before anything is written, so one that
 * spells a different name saves nothing. Returns the names that changed.
 */
export function setDomainSpellings(
  inputs: readonly DomainSpellingInput[],
  now: number = Date.now(),
): string[] {
  const next = new Map<string, string | null>();
  for (const input of inputs) {
    const key = assertDomainName(input.domainName);
    try {
      next.set(
        key,
        input.spelling === null ? null : spellingToKeep(key, input.spelling),
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Invalid spelling.';
      throw new Error(inputs.length > 1 ? `${key}: ${message}` : message);
    }
  }
  const writes: [string, StoredSpelling][] = [];
  const changed: string[] = [];
  for (const [key, spelling] of next) {
    const current = store.get(key)?.spelling ?? null;
    if (current === spelling) continue;
    changed.push(key);
    if (spelling === null) void store.delete(key);
    else writes.push([key, { spelling, updatedAt: now }]);
  }
  if (writes.length > 0) void store.setMany(writes);
  return changed;
}

/** Removes names' spellings (Delete: nothing about the name is kept). */
export function deleteDomainSpellings(domains: readonly string[]): void {
  for (const domain of domains) {
    const key = toAscii(domain);
    if (store.get(key)) void store.delete(key);
  }
}

/** A spelling read from a data bundle, re-checked; null when it doesn't hold. */
export function cleanDomainSpelling(
  key: string,
  value: unknown,
): StoredSpelling | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  if (!isDomainKey(key) || toAscii(key) !== key) return null;
  const v = value as Record<string, unknown>;
  if (typeof v.spelling !== 'string' || typeof v.updatedAt !== 'number')
    return null;
  try {
    const spelling = spellingToKeep(key, v.spelling);
    return spelling && spelling === cleanSpelling(v.spelling)
      ? { spelling, updatedAt: v.updatedAt }
      : null;
  } catch {
    return null;
  }
}
